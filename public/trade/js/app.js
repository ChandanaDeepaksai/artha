// Artha Trade shell: header (nav, alerts, appearance, kill switch), live ticker ribbon, routes,
// sign-in, the AI assistant and global overlays.
import { html, useState, useEffect, useRef } from '../../js/lib/ui.js';
import { useRoute } from '../../js/lib/router.js';
import { useT, workerOnline, runCommand, confirmT, signIn, signOut, selectAsset, command, setAppearance, markAlertsRead, clearAlerts, accessToken, openPriceAlert, activateKillSwitch, KILL_SWITCH_CONFIRM } from './store.js';
import { PriceAlertModal, PriceAlertList } from './components/price-alerts.js';
import { PreTradeHost } from './components/pretrade.js';
import { Mark, Icon, Toasts, ConfirmHost, Flash, Coin, Button, Field, Seg, Empty, timeAgo } from './kit.js';
import { MARKETS, ASSETS, fmtPrice, fmtPct } from './core/markets.js';
import { FONTS, THEMES, preloadFonts } from './theme.js';
import { Assistant, askAssistant } from '../../js/components/assistant.js';
import { tradeContext, tradeSuggestions } from './assistant-context.js';
import { protectionAlert, workerState } from './server-status.js';
import Terminal from './pages/terminal.js';
import Signals from './pages/signals.js';
import News from './pages/news.js';
import Bot from './pages/bot.js';
import Options from './pages/options.js';
import Performance from './pages/performance.js';
import Markets from './pages/markets.js';
import Backtest from './pages/backtest.js';
import Quant from './pages/quant.js';
import Setup from './pages/setup.js';

const ROUTES = { '/': Terminal, '/markets': Markets, '/signals': Signals, '/news': News, '/bot': Bot, '/quant': Quant, '/options': Options, '/performance': Performance, '/backtest': Backtest, '/setup': Setup };
const NAV = [
  { path: '/', label: 'Terminal', icon: 'candlestick_chart' },
  { path: '/markets', label: 'Markets', icon: 'query_stats' },
  { path: '/signals', label: 'Signals', icon: 'bolt' },
  { path: '/news', label: 'News', icon: 'newspaper' },
  { path: '/bot', label: 'Autopilot', icon: 'smart_toy' },
  { path: '/quant', label: 'Quant lab', icon: 'labs' },
  { path: '/options', label: 'Options', icon: 'shield' },
  { path: '/performance', label: 'Performance', icon: 'monitoring' },
  { path: '/backtest', label: 'Backtest', icon: 'science' },
  { path: '/setup', label: 'Setup', icon: 'settings' },
];
const FEED = { live: ['ok', 'Live data'], rest: ['warn', 'Polling'], reconnecting: ['warn', 'Reconnecting'], offline: ['bad', 'Offline'], connecting: ['warn', 'Connecting'] };

/** Close a popover when clicking outside it. */
function useOutside(open, setOpen) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const on = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', on);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', on); document.removeEventListener('keydown', key); };
  }, [open]);
  return ref;
}

function Appearance() {
  const s = useT();
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, setOpen);
  useEffect(() => { if (open) preloadFonts(); }, [open]);
  const a = s.appearance;
  return html`<div class="pop-wrap" ref=${ref}>
    <button class=${`icon-btn ${open ? 'on' : ''}`} onClick=${() => setOpen(!open)} title="Theme & font" aria-label="Theme and font" aria-expanded=${open}><${Icon} name=${s.theme === 'light' ? 'light_mode' : 'dark_mode'} /></button>
    ${open && html`<div class="popover" role="dialog" aria-label="Appearance">
      <h4>Theme</h4>
      <${Seg} block options=${THEMES.map((t) => ({ value: t.id, label: t.label, icon: t.icon }))} value=${a.theme} onChange=${(v) => setAppearance({ theme: v })} />
      <h4 style="margin-top:14px">Font</h4>
      ${FONTS.map((f) => html`<button class=${`font-opt ${a.font === f.id ? 'on' : ''}`} key=${f.id} style=${`font-family:${f.family}, system-ui, sans-serif`} onClick=${() => setAppearance({ font: f.id })}><span>${f.label}</span><small>Aa 1,234.56</small></button>`)}
    </div>`}
  </div>`;
}

function Bell() {
  const s = useT();
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, setOpen);
  const unread = s.alerts.filter((a) => !a.read).length;
  useEffect(() => { if (open) markAlertsRead(); }, [open, s.alerts.length]);
  const icon = (a) => (a.kind === 'news' ? 'newspaper' : a.kind === 'candle' ? 'candlestick_chart' : a.kind === 'level' ? 'notifications_active' : a.direction === 'up' ? 'trending_up' : 'trending_down');
  const hasLevels = !!(s.settings && s.settings.alerts && (s.settings.alerts.levels || []).some((l) => l.active !== false && !l.triggered_at));
  return html`<div class="pop-wrap" ref=${ref}>
    <button class=${`icon-btn ${open ? 'on' : ''}`} onClick=${() => setOpen(!open)} title="Alerts" aria-label=${`Alerts${unread ? ` (${unread} new)` : ''}`} aria-expanded=${open}>
      <${Icon} name="notifications" />${unread > 0 && html`<span class="bell-cnt">${unread > 9 ? '9+' : unread}</span>`}
    </button>
    ${open && html`<div class="popover alerts-pop" role="dialog" aria-label="Alerts">
      <div class="ap-head"><b>Alerts</b><span class="row gap-8"><button class="btn btn-ghost btn-xs" onClick=${() => { setOpen(false); openPriceAlert(s.selected); }}><${Icon} name="add_alert" />Price alert</button><a class="xs" href="#/bot" onClick=${() => setOpen(false)}>Settings</a>${s.alerts.length > 0 && html`<button class="btn btn-ghost btn-xs" onClick=${clearAlerts}>Clear</button>`}</span></div>
      ${hasLevels && html`<div class="ap-levels"><div class="ap-sub">Your price alerts</div><${PriceAlertList} compact /></div>`}
      <div class="alerts-list">${s.alerts.length ? s.alerts.map((a) => html`<div class=${`alert-row ${a.read ? '' : 'unread'}`} key=${a.id}>
          <span class=${`alert-ic ${a.kind === 'news' ? 'news' : a.direction}`}><${Icon} name=${icon(a)} /></span>
          <div style="min-width:0"><b class="small">${a.kind === 'news' ? 'News' : a.kind === 'candle' ? 'Big candle' : a.kind === 'level' ? 'Price alert' : 'Sudden move'} · ${a.asset}</b>
            <div class="xs text2" style="word-break:break-word">${a.link ? html`<a href=${a.link} target="_blank" rel="noopener noreferrer">${a.message}</a>` : a.message}</div></div>
          <time>${timeAgo(a.at)}</time>
        </div>`) : html`<${Empty} icon="notifications_off" title="No alerts yet">Your price alerts, sudden moves, big candles and high-impact news appear here — and as browser or Telegram notifications if you turn them on.<//>`}</div>
    </div>`}
  </div>`;
}

function Ribbon({ onSelect }) {
  const s = useT();
  return html`<div class="ribbon" role="tablist" aria-label="Markets">${ASSETS.map((a) => {
    const t = s.tickers[a] || {};
    const m = MARKETS[a];
    const chg = t.change;
    return html`<button class=${`tick ${s.selected === a ? 'on' : ''}`} key=${a} onClick=${() => onSelect(a)} role="tab" aria-selected=${s.selected === a}>
      <${Coin} asset=${a} size=${26} />
      <span class="tick-name"><span class="sym">${m.symbol}</span><span class="sub">${m.name} · perp</span></span>
      <span class="tick-px"><${Flash} value=${t.mark} text=${fmtPrice(a, t.mark)} class="px" /><span class=${`xs num ${chg >= 0 ? 'up' : 'down'}`}>${chg != null ? fmtPct(chg) : '—'}</span></span>
    </button>`;
  })}</div>`;
}

function Header({ path }) {
  const s = useT();
  const st = s.settings || {};
  const pending = s.plans.filter((p) => p.status === 'pending_approval' || p.pending_update).length;
  const online = workerOnline();
  const feed = FEED[s.feed] || ['warn', s.feed];
  // On narrow screens the sections scroll sideways: keep the open one in view.
  const nav = useRef(null);
  useEffect(() => { const n = nav.current; const a = n && n.querySelector('a.on'); if (a) n.scrollLeft = a.offsetLeft - n.offsetLeft - (n.clientWidth - a.offsetWidth) / 2; }, [path]);
  const liveStage = (s.wstate && s.wstate.statuses && s.wstate.statuses.live_enabled && s.wstate.statuses.live_stage) || null;
  async function kill() {
    if (st.kill_switch) {
      if (await confirmT({ title: 'Release the kill switch?', body: 'New trades will be allowed again, subject to your risk rules.', confirmLabel: 'Release' })) runCommand('kill_switch', { on: false }, { success: 'Kill switch released' }).catch(() => {});
      return;
    }
    if (await confirmT(KILL_SWITCH_CONFIRM)) activateKillSwitch().catch(() => {});
  }
  return html`<header class="t-header">
    <a class="app-back" href=${s.mode === 'demo' ? '../?demo' : '../'} title="Back to Artha — your money" aria-label="Back to Artha"><${Icon} name="arrow_back" /><span class="t-long">Back to Artha</span><span class="t-short">Artha</span></a>
    <a class="t-brand" href="#/"><${Mark} /><b>Artha <span>Trade</span></b></a>
    <nav class="t-nav" aria-label="Sections" ref=${nav}>${NAV.map((n) => html`<a href=${`#${n.path}`} class=${path === n.path ? 'on' : ''} key=${n.path} title=${n.label}><${Icon} name=${n.icon} /><span class="nl">${n.label}</span>${n.path === '/signals' && pending > 0 ? html`<span class="cnt">${pending}</span>` : ''}</a>`)}</nav>
    <div class="t-status">
      <span class=${`pill feed ${feed[0]} hide-sm`} title=${`Delta Exchange market data: ${feed[1]}`}><span class="dot"></span><span class="pl">${feed[1]}</span></span>
      ${s.mode === 'cloud' && html`<a class=${`pill ${online ? 'ok' : 'bad'} hide-sm`} href="#/setup" title="Autopilot server status"><span class="dot"></span><span class="pl">${online ? 'Autopilot online' : 'Autopilot offline'}</span></a>`}
      <span class=${`pill ${s.mode === 'demo' ? 'demo' : st.mode === 'live' ? 'live' : 'paper'}`} title=${liveStage === 'canary' ? 'Real-money canary: tiny fixed limits until the operator ends the canary' : ''}>${s.mode === 'demo' ? 'DEMO · PAPER' : st.mode === 'live' ? (liveStage === 'canary' ? 'LIVE · CANARY' : liveStage === 'testnet' ? 'LIVE · DEMO ACCOUNT' : 'LIVE') : 'PAPER'}</span>
      <${Bell} />
      <${Appearance} />
      <button class="icon-btn t-ai" onClick=${() => askAssistant()} title="Ask Trade AI" aria-label="Ask Trade AI"><${Icon} name="auto_awesome" /></button>
      <button class=${`kill ${st.kill_switch ? 'on' : ''}`} onClick=${kill} title="Kill switch: close ARTHA’s trades and halt new ones"><${Icon} name="power_settings_new" />${st.kill_switch ? 'HALTED' : 'KILL'}</button>
      ${s.mode === 'cloud' && html`<button class="icon-btn" onClick=${() => signOut()} title="Sign out" aria-label="Sign out"><${Icon} name="logout" /></button>`}
    </div>
  </header>`;
}

/**
 * Server problems that matter on every page, not only on Autopilot / Setup (phones hide the header's status pills):
 * a position on Delta without ARTHA's stop, or a trading server that has stopped answering.
 */
function StatusStrip({ path }) {
  const s = useT();
  if (s.mode !== 'cloud') return null;
  const bare = protectionAlert(s);
  const ws = workerState(s);
  return html`${bare && path !== '/bot' && html`<div class="callout bad sys-strip" role="alert" data-test="unprotected-strip">
      <${Icon} name="gpp_maybe" /><span><b>No stop-loss on Delta</b> for ${bare.list}. ${bare.action}</span>
      <a class="btn btn-xs btn-line" href="#/bot">Autopilot</a>
    </div>`}
    ${(ws === 'never' || ws === 'stale') && path !== '/setup' && html`<div class="callout warn sys-strip" role="status" data-test="worker-offline-strip">
      <${Icon} name="cloud_off" /><span>${ws === 'never'
        ? html`<b>The trading server isn’t connected yet.</b> Live orders, risk management and alerts run on it.`
        : html`<b>The trading server last checked in ${timeAgo(s.wstate.heartbeat_at)} ago.</b> Until it is back, ARTHA can’t send orders or manage open trades.`}</span>
      <a class="btn btn-xs btn-line" href="#/setup">Setup</a>
    </div>`}`;
}

function SignIn() {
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
    try { await signIn(em, pw); } catch (x) {
      const m = (x && x.message) || 'Could not sign in';
      if (/email/i.test(m) && !/password/i.test(m)) setErrors({ email: m });
      else setErrors({ pw: m });
      setBusy(false);
    }
  }
  return html`<div class="auth-wrap"><form class="auth-card panel" noValidate onSubmit=${submit}>
    <a class="t-brand" href="../"><${Mark} /><b>Artha <span>Trade</span></b></a>
    <div><h1 class="page-title">Sign in to trade</h1><p class="page-sub">Use your Artha account.</p></div>
    <${Field} label="Email" htmlFor="tr-email" error=${errors.email}><input id="tr-email" class="input" type="email" autocomplete="email" aria-invalid=${!!errors.email} placeholder="you@example.com" value=${email} onInput=${(e) => { setEmail(e.currentTarget.value); clear('email'); }} /><//>
    <${Field} label="Password" htmlFor="tr-pw" error=${errors.pw}><input id="tr-pw" class="input" type="password" autocomplete="current-password" aria-invalid=${!!errors.pw} placeholder="Enter your password" value=${pw} onInput=${(e) => { setPw(e.currentTarget.value); clear('pw'); }} /><//>
    <${Button} type="submit" variant="primary" size="lg" block loading=${busy}>Sign in<//>
    <div class="row between small"><a href="../">← Back to Artha</a><a href="?demo">Explore the demo →</a></div>
  </form></div>`;
}

export function App() {
  const s = useT();
  const route = useRoute();
  // A new section starts at its top, not where the last one was left.
  useEffect(() => { window.scrollTo(0, 0); }, [route.path]);
  if (s.phase === 'boot' || s.phase === 'loading') {
    return html`<div class="boot"><div class="col" style="align-items:center;gap:14px"><${Mark} /><span class="small">Connecting to the markets…</span></div></div>`;
  }
  if (s.phase === 'signin') return html`<div class="t-app"><${SignIn} /><${Toasts} /></div>`;
  if (s.phase === 'error') {
    return html`<div class="boot"><div class="panel pad" style="max-width:540px">
      <h2>Couldn’t start Artha Trade</h2><p class="text2 mt-8">${s.error}</p>
      <div class="row gap-8 mt-16"><${Button} variant="primary" onClick=${() => location.reload()}>Retry<//><a class="btn btn-line" href="?demo">Open the demo</a></div>
    </div></div>`;
  }
  const Page = ROUTES[route.path] || Terminal;
  const select = (a) => { selectAsset(a); if (route.path !== '/') location.hash = '#/'; };
  return html`<div class="t-app">
    ${s.mode === 'demo' && html`<div class="demo-strip"><${Icon} name="science" /><span>Demo: sample trade ideas from two fictional accounts (<b>@demo_alpha</b>, <b>@demo_beta</b>), paper-traded on live Delta prices. Add the accounts you follow in Autopilot → Sources on X.</span><button class="btn btn-xs btn-line" onClick=${() => command('next_post').catch(() => {})}>Send a sample post now</button></div>`}
    <${Header} path=${route.path} />
    <${Ribbon} onSelect=${select} />
    <main class="t-main" key=${route.path}><${StatusStrip} path=${route.path} /><${Page} route=${route} /></main>
    <footer class="t-foot"><span>Artha Trade · market data from Delta Exchange India · news from public crypto feeds</span><span>Not investment advice. Leveraged derivatives can lose money quickly.</span></footer>
    <${Toasts} /><${ConfirmHost} /><${PreTradeHost} />
    ${s.priceAlert && html`<${PriceAlertModal} key=${`${s.priceAlert.asset}:${s.priceAlert.price}`} asset=${s.priceAlert.asset} price=${s.priceAlert.price} />`}
    <${Assistant} app="trade" title="Trade AI" endpoint="../api/chat" getContext=${tradeContext} getSuggestions=${tradeSuggestions} getToken=${accessToken} dockOnMobile />
  </div>`;
}
