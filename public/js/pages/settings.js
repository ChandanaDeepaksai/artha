// Settings: profile, SMS auto-capture, categories, rules, data, account.
import { html, useState, useMemo, useRef, useEffect } from '../lib/ui.js';
import { Card, Icon, Button, Field, CatIcon, Badge, Toggle, Chip, useCopy } from '../components/common.js';
import {
  useStore, openModal, updateProfile, updateSettings, regenerateToken, exportJSON, exportCSV, importJSON, resetDemo, wipeAllData,
  signOut, confirmDialog, applyRulesToUncategorized, auth, toast, importFromPhone, refreshProfile, makeEmailAddress,
} from '../data/store.js';
import { useRoute, setQuery, navigate } from '../lib/router.js';
import { parseSms } from '../core/sms-parser.js';
import { buildTransaction, splitPattern } from '../core/categorize.js';
import { parseEmail, parseMime, htmlToText, classifyEmail, extractAlertText, BANK_SENDER_DOMAINS } from '../core/email-parser.js';
import { UPI_APPS, methodLabel } from '../core/defaults.js';
import { money, plural } from '../lib/format.js';
import { useAndroid, platform, captureUrl, isConnectedTo, connectAndroid, androidCall } from '../lib/android.js';
import { setOfferSms } from '../data/deals.js';

const SECTIONS = [
  { id: 'profile', label: 'Profile & preferences', icon: 'person' },
  { id: 'capture', label: 'Auto-capture (SMS & email)', icon: 'bolt' },
  { id: 'categories', label: 'Categories', icon: 'category' },
  { id: 'rules', label: 'Auto-categorisation', icon: 'auto_awesome' },
  { id: 'data', label: 'Import, export & backup', icon: 'cloud_download' },
  { id: 'account', label: 'Account & security', icon: 'lock' },
];
const CURRENCIES = [['INR', 'en-IN', 'Indian Rupee (₹)'], ['USD', 'en-US', 'US Dollar ($)'], ['EUR', 'en-IE', 'Euro (€)'], ['GBP', 'en-GB', 'British Pound (£)'], ['AED', 'en-AE', 'UAE Dirham'], ['SGD', 'en-SG', 'Singapore Dollar'], ['AUD', 'en-AU', 'Australian Dollar'], ['CAD', 'en-CA', 'Canadian Dollar']];
export const APP_PAGE = '/app/';
export const APK_URL = '/downloads/artha.apk';

/** '2 min ago' from an epoch-ms number or an ISO string. */
export function timeAgo(v) {
  const t = typeof v === 'number' ? v : Date.parse(v || '');
  if (!Number.isFinite(t) || t <= 0) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0); return true; } catch { return false; }
}

function ProfileSection() {
  const s = useStore();
  const p = s.profile || {};
  const st = p.settings || {};
  const detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [f, setF] = useState({
    name: p.name || '', currency: p.currency || 'INR', month_start_day: p.month_start_day || 1, default_upi_app: p.default_upi_app || '',
    timezone: st.timezone || detectedTz, savings_target: Math.round((st.savings_target || 0.2) * 100), default_account_id: st.default_account_id || '',
  });
  const [errors, setErrors] = useState({});
  const set = (x) => setF((o) => ({ ...o, ...x }));
  const [busy, setBusy] = useState(false);
  async function save() {
    const next = {};
    if (!f.timezone.trim()) next.timezone = 'Type your time zone, e.g. Asia/Kolkata';
    else if (!validTimeZone(f.timezone.trim())) next.timezone = `“${f.timezone.trim()}” isn't a time zone — try ${detectedTz}`;
    if (f.name.length > 60) next.name = 'Keep your name under 60 characters';
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    const cur = CURRENCIES.find((c) => c[0] === f.currency);
    await updateProfile({
      name: f.name.trim(), currency: f.currency, locale: cur ? cur[1] : 'en-IN', month_start_day: Number(f.month_start_day), default_upi_app: f.default_upi_app || null,
      settings: { ...st, timezone: f.timezone.trim(), savings_target: Number(f.savings_target) / 100, default_account_id: f.default_account_id || null },
    });
    setBusy(false);
  }
  return html`<div class="col gap-20">
    <${Card} title="Profile & preferences" sub="How Artha greets you and counts your money">
      <div class="form-grid">
        <${Field} label="Your name" htmlFor="set-name" error=${errors.name}><input class="input" id="set-name" aria-invalid=${!!errors.name} value=${f.name} onInput=${(e) => { set({ name: e.currentTarget.value }); setErrors((x) => ({ ...x, name: '' })); }} /><//>
        <${Field} label="Currency"><select class="select" value=${f.currency} onChange=${(e) => set({ currency: e.currentTarget.value })}>${CURRENCIES.map(([c, , l]) => html`<option value=${c}>${l}</option>`)}</select><//>
        <${Field} label="Budget month starts on" hint="Set to your salary day to budget pay-cheque to pay-cheque"><select class="select" value=${f.month_start_day} onChange=${(e) => set({ month_start_day: e.currentTarget.value })}>
          ${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => html`<option value=${d}>${d === 1 ? '1st (calendar month)' : `Day ${d}`}</option>`)}</select><//>
        <${Field} label="Savings target" hint="Insights use it to judge your savings rate"><select class="select" value=${f.savings_target} onChange=${(e) => set({ savings_target: e.currentTarget.value })}>
          ${[10, 15, 20, 25, 30, 40, 50].map((v) => html`<option value=${v}>${v}% of income</option>`)}</select><//>
        <${Field} label="Main UPI app" hint="Tagged on UPI payments captured from SMS"><select class="select" value=${f.default_upi_app} onChange=${(e) => set({ default_upi_app: e.currentTarget.value })}>
          <option value="">Not set</option>${UPI_APPS.map((a) => html`<option value=${a}>${a}</option>`)}</select><//>
        <${Field} label="Default account for new entries"><select class="select" value=${f.default_account_id} onChange=${(e) => set({ default_account_id: e.currentTarget.value })}>
          <option value="">First bank account</option>${s.accounts.filter((a) => !a.archived).map((a) => html`<option value=${a.id}>${a.name}</option>`)}</select><//>
        <${Field} label="Time zone" class="full" htmlFor="set-tz" error=${errors.timezone} hint=${`Detected: ${detectedTz}`}><input class="input" id="set-tz" aria-invalid=${!!errors.timezone} value=${f.timezone} onInput=${(e) => { set({ timezone: e.currentTarget.value }); setErrors((x) => ({ ...x, timezone: '' })); }} /><//>
      </div>
      <div class="row mt-20" style="justify-content:flex-end"><${Button} icon="check" loading=${busy} onClick=${save}>Save preferences<//></div>
    <//>
    <${SetupShortcuts} />
  </div>`;
}

/** Quick way back to the onboarding checklist and the most common "where do I add…?" actions. */
function SetupShortcuts() {
  const s = useStore();
  const st = (s.profile && s.profile.settings) || {};
  const hidden = !!st.onboarding_dismissed;
  return html`<${Card} title="Setup guide" sub="Add accounts, connect your phone and broker, set budgets">
    <div class="list" style="margin:-6px">
      <div class="list-row wrap-row">
        <${CatIcon} icon="checklist" color="#0E6B57" size="sm" />
        <div class="grow"><b>“Get set up” checklist</b><div class="xs muted">${hidden ? 'Hidden from your Overview' : 'Showing on your Overview'}</div></div>
        ${hidden
          ? html`<${Button} size="sm" variant="secondary" icon="visibility" onClick=${async () => { await updateSettings({ onboarding_dismissed: false }); navigate('/'); toast('Setup guide is back on your Overview', { tone: 'success', icon: 'checklist' }); }}>Show on Overview<//>`
          : html`<${Button} size="sm" variant="ghost" onClick=${() => navigate('/')}>Open<//>`}
      </div>
      <button type="button" class="list-row clickable plain-row" onClick=${() => openModal('account')}>
        <${CatIcon} icon="account_balance" color="#2E86C1" size="sm" />
        <div class="grow"><b>Add a bank account or card</b><div class="xs muted">Banks, credit cards, wallets, loans and other assets — all are listed under Portfolio</div></div>
        <${Icon} name="chevron_right" class="faint" />
      </button>
      <button type="button" class="list-row clickable plain-row" onClick=${() => navigate('/stocks')}>
        <${CatIcon} icon="monitoring" color="#0E6B57" size="sm" />
        <div class="grow"><b>Connect your stock broker</b><div class="xs muted">See every holding from Zerodha, Groww, Upstox, Angel One and more</div></div>
        <${Icon} name="chevron_right" class="faint" />
      </button>
      <button type="button" class="list-row clickable plain-row" onClick=${() => setQuery({ section: 'capture' })}>
        <${CatIcon} icon="sms" color="#D99A29" size="sm" />
        <div class="grow"><b>Auto-capture bank SMS</b><div class="xs muted">Record every UPI and card spend automatically</div></div>
        <${Icon} name="chevron_right" class="faint" />
      </button>
    </div>
  <//>`;
}

function CopyBox({ text, mask, label = 'Copy' }) {
  const [copied, copy] = useCopy();
  const [show, setShow] = useState(!mask);
  return html`<div class="copy-row">
    <div class="code">${show ? text : `${text.slice(0, 14)}${'•'.repeat(14)}${text.slice(-4)}`}</div>
    ${mask && html`<button class="icon-btn outlined" aria-label=${show ? 'Hide' : 'Show'} onClick=${() => setShow(!show)}><${Icon} name=${show ? 'visibility_off' : 'visibility'} /></button>`}
    <button class="icon-btn outlined" aria-label=${label} title=${label} onClick=${() => copy(text)}><${Icon} name=${copied ? 'check' : 'content_copy'} /></button>
  </div>`;
}

// ------------------------------------------------------------------ QR code (vendor/qrcode.js, loaded on demand)
let qrLoading = null;
function loadQr() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  if (!qrLoading) {
    qrLoading = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = './vendor/qrcode.js';
      el.async = true;
      el.onload = () => (window.qrcode ? resolve(window.qrcode) : reject(new Error('QR library missing')));
      el.onerror = () => reject(new Error('Could not load the QR library'));
      document.head.appendChild(el);
    });
  }
  return qrLoading;
}
export function qrSvg(qrcode, text, size = 168) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const q = 2; // quiet zone in modules
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 2 * q} ${n + 2 * q}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#15171a"/></svg>`;
}
function QrCode({ text, size = 168 }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    let alive = true;
    loadQr().then((q) => { if (alive) setSvg(qrSvg(q, text, size)); }).catch(() => {});
    return () => { alive = false; };
  }, [text, size]);
  return html`<div class="qr" style=${`width:${size}px;height:${size}px`} dangerouslySetInnerHTML=${{ __html: svg }}></div>`;
}

// ------------------------------------------------------------------ auto-capture
function captureState({ s, android, plat, token, smsCount, last }) {
  if (s.mode === 'demo' && plat === 'android-app') return { tone: 'warn', icon: 'login', title: 'Sign in to turn on auto-capture', text: 'You’re in the demo. Sign in with your own account and Artha will start recording the bank SMS on this phone.', action: 'signin' };
  if (s.mode === 'demo') return { tone: 'info', icon: 'science', title: 'You’re exploring the demo', text: 'Auto-capture starts working as soon as you use Artha with your own account. Meanwhile, try the sample message below.' };
  if (plat === 'android-app') {
    const connected = isConnectedTo(android, token);
    const sms = (android && android.sms) || {};
    if (connected && sms.receive) {
      return { tone: 'pos', icon: 'check_circle', title: 'Auto-capture is on for this phone', text: `Every bank or card SMS on this phone is recorded instantly${android.lastForwardAt ? ` · last one ${timeAgo(android.lastForwardAt)}` : ''}.` };
    }
    return { tone: 'warn', icon: 'touch_app', title: 'One tap left', text: 'Allow Artha to read bank SMS on this phone and every UPI or card payment will be recorded for you.', action: 'allow' };
  }
  if (smsCount > 0) return { tone: 'pos', icon: 'check_circle', title: 'Auto-capture is working', text: `${plural(smsCount, 'transaction')} recorded from SMS so far${last ? ` · last one ${timeAgo(last.created_at) || 'recently'}` : ''}.` };
  return { tone: 'brand', icon: 'bolt', title: 'Let Artha record your spending for you', text: 'Your bank sends an SMS after every UPI or card payment. Install the Artha app on your Android phone, allow SMS access once, and every payment lands here automatically — no typing.' };
}

function ThisPhoneCard({ android, token }) {
  const sms = (android && android.sms) || {};
  const connected = isConnectedTo(android, token);
  const [busy, setBusy] = useState(false);
  async function importPast() {
    setBusy(true);
    try { await importFromPhone(90); } finally { setBusy(false); }
  }
  return html`<${Card} title="This phone" sub=${(android && android.device) || 'Artha for Android'}>
    <div class="list" style="margin:-6px">
      <div class="list-row">
        <${CatIcon} icon="sms" color=${sms.receive ? '#13795B' : '#B0730F'} size="sm" />
        <div class="grow"><b>Read bank SMS</b><div class="xs muted">${sms.receive ? 'Allowed — only bank and card messages are sent, never OTPs or chats' : 'Not allowed yet'}</div></div>
        ${sms.receive && connected ? html`<${Badge} tone="pos" icon="check">On<//>` : html`<${Button} size="sm" icon="touch_app" onClick=${() => { if (!connected) connectAndroid(token); else androidCall('requestSmsPermission'); }}>Allow<//>`}
      </div>
      <div class="list-row">
        <${CatIcon} icon="notifications_active" color="#3460A8" size="sm" />
        <div class="grow"><b>Notify me after each capture</b><div class="xs muted">e.g. “₹450 · Swiggy → Eating Out” and budget warnings</div></div>
        <${Toggle} id="and-notify" checked=${!!(android && android.notifications)} onChange=${(v) => androidCall('setNotifications', v)} />
      </div>
      ${android && Object.prototype.hasOwnProperty.call(android, 'offerSms') && html`<div class="list-row">
        <${CatIcon} icon="confirmation_number" color="#C2410C" size="sm" />
        <div class="grow"><b>Save coupons from brand SMS</b><div class="xs muted">Promo codes from Swiggy, Zomato, Amazon and other brands go to Deals → Your coupons. Off unless you turn it on.</div></div>
        <${Toggle} id="and-offers" checked=${!!android.offerSms} onChange=${async (v) => {
          const on = await setOfferSms(v);
          if (v && !on) toast('Allow SMS access first, then turn this on', { tone: 'warn', icon: 'sms_failed' });
        }} />
      </div>`}
      <div class="list-row">
        <${CatIcon} icon="history" color="#8667D0" size="sm" />
        <div class="grow"><b>Import past bank SMS</b><div class="xs muted">Bring in the last 90 days from this phone — you review everything before it's saved</div></div>
        <${Button} size="sm" variant="secondary" icon="download" loading=${busy} disabled=${!sms.read} onClick=${importPast}>Import<//>
      </div>
    </div>
    ${!sms.receive && html`<div class="callout warn mt-12"><${Icon} name="info" /><span>${(android && android.sdk >= 33)
      ? html`If the Allow button doesn't show a prompt, open <b>Settings → Apps → Artha → ⋮ → Allow restricted settings</b>, then come back and tap Allow again.`
      : html`If no prompt appears, allow SMS for Artha in <b>Settings → Apps → Artha → Permissions</b>.`} <button type="button" class="link-btn small" onClick=${() => androidCall('openAppSettings')}>Open app settings</button></span></div>`}
    <p class="xs muted mt-12">On Xiaomi, Oppo, Vivo and some other phones, also turn on <b>Autostart</b> for Artha and set battery use to <b>No restrictions</b>, so new SMS are captured even when the app is closed.</p>
    <div class="row wrap gap-16 mt-12 xs muted">
      <span>Captured on this phone: <b class="ink">${(android && android.forwarded) || 0}</b></span>
      ${android && android.pending > 0 && html`<span>Waiting for internet: <b class="ink">${android.pending}</b></span>`}
      ${android && android.lastMessage && html`<span class="truncate">Last: ${android.lastMessage}</span>`}
    </div>
  <//>`;
}

function GetAndroidAppCard({ compact }) {
  return html`<div class="col gap-12">
    <ol class="steps">
      <li><b>Download the Artha app</b> and open the file. If Android asks, allow installing apps from your browser.</li>
      <li><b>Sign in</b> with this account.</li>
      <li>Tap <b>Allow</b> when Artha asks to read SMS. Done — every bank SMS is recorded from now on, and you can import the last 90 days in one tap.</li>
    </ol>
    <div class="row wrap gap-8">
      <a class="btn btn-primary" href=${APK_URL} download><${Icon} name="download" />Download for Android</a>
      ${!compact && html`<a class="btn btn-ghost" href=${APP_PAGE} target="_blank" rel="noopener">More about the app</a>`}
    </div>
    <p class="xs muted">Artha only reads bank and card messages — never OTPs, contacts or personal chats.</p>
    <details class="hint-details">
      <summary>Android blocked the install or the SMS permission?</summary>
      <ul class="adv-list xs">
        <li><b>“App blocked to protect your device”</b> — Google Play Protect blocks apps that read SMS when they're installed from a browser in some countries, including India. Install it from a computer instead: connect your phone with USB debugging on and run <code>adb install artha.apk</code>.</li>
        <li><b>SMS permission greyed out</b> (Android 13+) — open Settings → Apps → Artha → ⋮ → <b>Allow restricted settings</b>, then come back and tap Allow.</li>
        <li><b>Prefer the Play Store?</b> Use MacroDroid instead — see <b>Advanced → Use another SMS app</b> below.</li>
      </ul>
    </details>
  </div>`;
}

function IphoneCard({ token, demo }) {
  return html`<div class="col gap-12">
    <p class="small" style="color:var(--ink-2)">iPhones don't let apps read SMS, so Artha uses a one-time Shortcut instead (about 2 minutes).</p>
    <ol class="steps">
      <li>${demo ? html`Sign in with your own account to get your <b>personal capture link</b> (the demo doesn't have one).` : html`Copy your capture link: <div class="mt-8"><${CopyBox} text=${captureUrl(token)} mask label="Copy capture link" /></div>`}</li>
      <li>Open <b>Shortcuts → Automation → New Automation → Message</b>. Set <b>Message Contains</b> to <code>debited</code> and choose <b>Run Immediately</b>.</li>
      <li>Add the action <b>Get Contents of URL</b>: paste the link, Method <b>POST</b>, Request Body <b>JSON</b> with a field <code>text</code> = <i>Shortcut Input</i>.</li>
      <li>Repeat for messages containing <code>spent</code> and <code>credited</code>. Optional: add <b>Show Notification</b> to see each capture.</li>
    </ol>
  </div>`;
}

function SetUpPhoneCard({ plat, token, demo }) {
  const [tab, setTab] = useState(plat === 'ios' ? 'ios' : 'android');
  const appLink = `${location.origin}${APP_PAGE}`;
  if (plat === 'android') return html`<${Card} title="Get the Artha app" sub="Install once — then it just works"><${GetAndroidAppCard} /><//>`;
  if (plat === 'ios') return html`<${Card} title="Set up your iPhone" sub="One-time, about 2 minutes"><${IphoneCard} token=${token} demo=${demo} /><//>`;
  return html`<${Card} title="Set up your phone" sub="Payments happen on your phone, so capture is set up there"
    action=${html`<div class="seg" role="tablist"><button class=${tab === 'android' ? 'on' : ''} onClick=${() => setTab('android')}><${Icon} name="android" />Android</button><button class=${tab === 'ios' ? 'on' : ''} onClick=${() => setTab('ios')}><${Icon} name="phone_iphone" />iPhone</button></div>`}>
    ${tab === 'android' ? html`<div class="phone-setup">
      <div class="qr-box"><${QrCode} text=${appLink} /><span class="xs muted">Scan with your phone's camera</span></div>
      <div class="grow"><${GetAndroidAppCard} compact /><div class="xs muted mt-8">Or open <b>${appLink.replace(/^https?:\/\//, '')}</b> on your phone.</div></div>
    </div>` : html`<${IphoneCard} token=${token} demo=${demo} />`}
  <//>`;
}

function RecentCaptures({ s }) {
  const list = s.transactions.filter((t) => t.source === 'sms' || t.source === 'email').sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))).slice(0, 5);
  if (!list.length) return null;
  const cats = new Map(s.categories.map((c) => [c.id, c]));
  return html`<${Card} title="Recently captured" sub="The latest transactions Artha recorded from your bank SMS and emails" action=${html`<a class="card-link" href="#/transactions">All transactions<${Icon} name="chevron_right" /></a>`}>
    <div class="list" style="margin:-6px">${list.map((t) => {
      const c = cats.get(t.category_id);
      return html`<div class="list-row" key=${t.id}>
        <${CatIcon} cat=${c} icon=${c ? undefined : 'help'} size="sm" />
        <div class="grow" style="min-width:0"><b class="truncate" style="display:block">${t.merchant || 'Untitled'}</b><div class="xs muted">${c ? c.name : 'Uncategorised'} · ${t.source === 'email' ? 'email' : 'SMS'} · ${timeAgo(t.created_at) || t.date}</div></div>
        <b class=${`num ${t.type === 'income' ? 'pos' : ''}`}>${t.type === 'income' ? '+' : ''}${money(t.amount, { decimals: t.amount % 1 ? 2 : 0 })}</b>
      </div>`;
    })}</div>
  <//>`;
}

function TryParser({ s }) {
  const [sample, setSample] = useState('Sent Rs.450.00 From HDFC Bank A/C *4521 To SWIGGY On 26/11/26 Ref 633012345678 Not You? Call 18002586161');
  const parsed = useMemo(() => (sample.trim() ? parseSms(sample, { timeZone: s.profile?.settings?.timezone || undefined }) : null), [sample]);
  const built = parsed ? buildTransaction(parsed, { rules: s.rules, categories: s.categories, accounts: s.accounts, defaultUpiApp: s.profile && s.profile.default_upi_app, raw: sample }) : null;
  const cat = built && s.categories.find((c) => c.id === built.category_id);
  return html`<${Card} title="See how a message is read" sub="Paste any bank SMS to see what Artha would record">
    <textarea class="textarea mono" rows="3" value=${sample} onInput=${(e) => setSample(e.currentTarget.value)} aria-label="Sample SMS"></textarea>
    ${sample.trim() && (built ? html`<div class="parsed-grid mt-16">
      <div><div class="k">Amount</div><div class="v">${money(built.amount, { decimals: built.amount % 1 ? 2 : 0 })}</div></div>
      <div><div class="k">Type</div><div class="v" style="text-transform:capitalize">${built.type}</div></div>
      <div><div class="k">Merchant</div><div class="v">${built.merchant}</div></div>
      <div><div class="k">Category</div><div class="v">${cat ? cat.name : 'Uncategorised'}</div></div>
      <div><div class="k">Account</div><div class="v">${built._account ? built._account.name : parsed.accountLast4 ? `••${parsed.accountLast4} (add this account)` : '—'}</div></div>
      <div><div class="k">Date</div><div class="v">${built.date}${built.time ? ` ${built.time}` : ''}</div></div>
      <div><div class="k">Method</div><div class="v">${methodLabel(built.method)}${built.app ? ` · ${built.app}` : ''}</div></div>
      <div><div class="k">Reference</div><div class="v">${parsed.ref || '—'}</div></div>
      ${parsed.balance != null && html`<div><div class="k">Balance after</div><div class="v">${money(parsed.balance)}</div></div>`}
    </div>` : html`<div class="callout warn mt-16"><${Icon} name="block" /><span>Ignored — this isn't a completed payment (OTPs, requests, reminders and offers are skipped).</span></div>`)}
  <//>`;
}

function TelegramAlerts() {
  const s = useStore();
  const cfg = s.config || {};
  const [chat, setChat] = useState((s.profile && s.profile.telegram_chat_id) || '');
  const [err, setErr] = useState('');
  if (!cfg.telegram) return null;
  async function save() {
    const v = chat.trim();
    if (v && !/^-?\d{5,20}$/.test(v)) { setErr('Your chat ID is a number, e.g. 123456789'); return; }
    await updateProfile({ telegram_chat_id: v || null });
  }
  return html`<div class="adv-block">
    <b>Telegram alerts</b>
    <p class="xs muted mt-4">Get budget warnings as Telegram messages. ${cfg.telegramBot ? html`Open <a href=${`https://t.me/${cfg.telegramBot}`} target="_blank" rel="noopener">@${cfg.telegramBot}</a> and tap <b>Start</b>, then` : 'Message the site’s Artha bot once, then'} get your chat ID from <b>@userinfobot</b> and paste it here.</p>
    <div class="row gap-8 mt-8 start">
      <div class="grow col gap-4"><input class="input" aria-label="Telegram chat ID" aria-invalid=${!!err} placeholder="Chat ID, e.g. 123456789" value=${chat} onInput=${(e) => { setChat(e.currentTarget.value); setErr(''); }} />${err && html`<span class="field-error" role="alert">${err}</span>`}</div>
      <${Button} variant="secondary" onClick=${save}>Save<//>
    </div>
  </div>`;
}

function AdvancedCapture({ token, demo }) {
  return html`<details class="card advanced">
    <summary><span class="row gap-8"><${Icon} name="tune" /><b>Advanced</b><span class="small muted">Capture link, other SMS apps, Telegram</span></span><${Icon} name="expand_more" class="faint chev" /></summary>
    <div class="col gap-20 mt-16">
      ${!demo && html`<div class="adv-block">
        <b>Your private capture link</b>
        <p class="xs muted mt-4">The Artha app sets this up for you. You only need it for the iPhone Shortcut or another SMS app. Anyone with this link can add transactions to your account — make a new one if it leaks (you'll need to reconnect your phone).</p>
        <div class="mt-8"><${CopyBox} text=${captureUrl(token)} mask label="Copy capture link" /></div>
        <div class="row wrap gap-8 mt-8">
          <${Button} variant="secondary" size="sm" icon="key" onClick=${async () => { if (await confirmDialog({ title: 'Make a new capture link?', body: 'The old link stops working. The Artha app reconnects automatically the next time you open it; other SMS apps need the new link.', confirmLabel: 'Make new link' })) regenerateToken(); }}>Make a new link<//>
        </div>
      </div>`}
      <div class="adv-block">
        <b>Use another SMS app instead (Android)</b>
        <p class="xs muted mt-4">Prefer an automation app you already use? Forward every SMS to your capture link as JSON — Artha ignores OTPs and promotions on its own.</p>
        <ul class="adv-list xs">
          <li><b>MacroDroid:</b> trigger <i>SMS Received</i> (any number) → action <i>HTTP Request</i>, POST to your capture link, body <code>{"text": "[SMS message]", "sender": "[SMS number]"}</code>. Save the reply in a variable and show it as a notification.</li>
          <li><b>SMS-to-URL forwarders:</b> set the webhook URL to your capture link and keep the default JSON (Artha reads <code>text</code>, <code>from</code> and <code>receivedStamp</code>).</li>
        </ul>
      </div>
      <${TelegramAlerts} />
    </div>
  </details>`;
}

// ------------------------------------------------------------------ bank emails (forwarding address)
const EMAIL_RESULT = {
  recorded: 'recorded as a transaction',
  duplicate: 'already recorded from SMS',
  gmail_confirmation: 'Gmail forwarding confirmation received',
  not_bank_sender: 'ignored — not a bank sender',
  otp: 'ignored — an OTP',
  statement: 'ignored — a statement',
  promo: 'ignored — an offer / promotion',
  reminder: 'ignored — a reminder, not a payment',
  request: 'ignored — a payment request',
  no_transaction: 'ignored — no completed payment found',
  unreadable: 'could not be read',
};

/** Gmail search for bank alert senders (amazon.in is left out so Amazon order emails aren't forwarded; bank.in is
 * the shared suffix of the banks' own .bank.in domains, which are listed one by one). Same list as docs/EMAIL_CAPTURE.md. */
export function gmailFilterQuery(domains = BANK_SENDER_DOMAINS) {
  const list = [...new Set((domains || []).filter((d) => d && d !== 'amazon.in' && d !== 'bank.in'))];
  return `from:(${list.join(' OR ')})`;
}

/** What Artha would record from a pasted email (full message with headers, or just the text of the email). */
function previewEmail(text, timeZone) {
  const raw = String(text || '');
  if (!raw.trim()) return null;
  const looksMime = /^(?:from|subject|received|return-path|delivered-to|mime-version|date|to|message-id):/im.test(raw.slice(0, 2000));
  if (looksMime) {
    const r = parseEmail(raw, { receivedAt: Date.now(), timeZone });
    if (r && r.ok) return { ok: true, parsed: r.parsed, alertText: r.alertText };
    if (r && r.reason !== 'not_bank_sender') return { ok: false, reason: r.reason };
    const m = parseMime(raw);
    return previewBody(m.headers.subject || '', m.text || htmlToText(m.html || ''), timeZone, true);
  }
  return previewBody('', /<\/?[a-z][\s\S]*>/i.test(raw) ? htmlToText(raw) : raw, timeZone, false);
}
function previewBody(subject, body, timeZone, unknownSender) {
  const kind = classifyEmail({ subject, text: body });
  if (kind && kind !== 'alert') return { ok: false, reason: kind };
  const alertText = extractAlertText({ subject, text: body });
  const parsed = alertText ? parseSms(alertText, { receivedAt: Date.now(), timeZone }) : null;
  return parsed ? { ok: true, parsed, alertText, unknownSender } : { ok: false, reason: 'no_transaction' };
}

function EmailTester({ s }) {
  const [text, setText] = useState('');
  const tz = (s.profile && s.profile.settings && s.profile.settings.timezone) || undefined;
  const r = useMemo(() => previewEmail(text, tz), [text, tz]);
  const built = r && r.ok ? buildTransaction(r.parsed, { rules: s.rules, categories: s.categories, accounts: s.accounts, defaultUpiApp: s.profile && s.profile.default_upi_app, raw: r.alertText, source: 'email' }) : null;
  const cat = built && s.categories.find((c) => c.id === built.category_id);
  return html`<details class="hint-details mt-12" data-test="email-tester">
    <summary>Test with a bank email</summary>
    <p class="xs muted mt-8">Paste a bank alert email (the text, or the full message from Gmail's “Show original”) to see what Artha would record. Nothing is saved.</p>
    <textarea class="textarea mono mt-8" rows="4" value=${text} onInput=${(e) => setText(e.currentTarget.value)} aria-label="Bank email" placeholder="Dear Customer, Rs.499.00 has been debited from account **4521 to VPA swiggy@icici on 01-12-26…"></textarea>
    ${r && (built ? html`<div class="parsed-grid mt-12">
      <div><div class="k">Amount</div><div class="v">${money(built.amount, { decimals: built.amount % 1 ? 2 : 0 })}</div></div>
      <div><div class="k">Type</div><div class="v" style="text-transform:capitalize">${built.type}</div></div>
      <div><div class="k">Merchant</div><div class="v">${built.merchant}</div></div>
      <div><div class="k">Category</div><div class="v">${cat ? cat.name : 'Uncategorised'}</div></div>
      <div><div class="k">Account</div><div class="v">${built._account ? built._account.name : r.parsed.accountLast4 ? `••${r.parsed.accountLast4}` : '—'}</div></div>
      <div><div class="k">Date</div><div class="v">${built.date}${built.time ? ` ${built.time}` : ''}</div></div>
    </div>${r.unknownSender ? html`<p class="xs muted mt-8">Forwarded emails must come from your bank's own address, or Artha ignores them.</p>` : null}`
      : html`<div class="callout warn mt-12"><${Icon} name="block" /><span>${EMAIL_RESULT[r.reason] || 'Ignored — no completed payment found'}.</span></div>`)}
  </details>`;
}

function EmailCaptureCard() {
  const s = useStore();
  const cfg = s.config || {};
  const p = s.profile || {};
  const demo = s.mode === 'demo';
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const status = (p.email_status && typeof p.email_status === 'object') ? p.email_status : {};
  const token = p.email_token || '';
  const address = token && cfg.emailDomain ? `u-${token}@${cfg.emailDomain}` : '';
  const emailCount = s.transactions.filter((t) => t.source === 'email').length;
  const confirm = status.gmail_confirmation && Date.now() - Date.parse(status.gmail_confirmation.at || 0) < 7 * 864e5 ? status.gmail_confirmation : null;
  const filter = gmailFilterQuery();
  const [copiedFilter, copyFilter] = useCopy();

  async function create(rotate) {
    if (rotate && !(await confirmDialog({ title: 'Make a new forwarding address?', body: 'The old address stops working. Update the forwarding address in Gmail / Outlook afterwards.', confirmLabel: 'Make new address' }))) return;
    setBusy(true);
    try { await makeEmailAddress(); } finally { setBusy(false); }
  }
  async function refresh() {
    setRefreshing(true);
    try { await refreshProfile(); } finally { setRefreshing(false); }
  }

  const sub = 'A backup for SMS: forward your bank’s alert emails to a private address';
  if (demo) {
    return html`<${Card} title="Bank emails" sub=${sub}>
      <p class="small muted">Sign in with your own account to get a private forwarding address. Then a Gmail or Outlook filter sends every bank alert email to Artha — useful on iPhone, or when SMS access is off.</p>
      <${EmailTester} s=${s} />
    <//>`;
  }
  if (!cfg.emailDomain) {
    return html`<${Card} title="Bank emails" sub=${sub}>
      <div class="callout info"><${Icon} name="info" /><span>Email capture isn’t switched on for this Artha site yet. The site owner sets it up once (a free Cloudflare email route plus two settings) — see <b>docs/EMAIL_CAPTURE.md</b>.</span></div>
      <${EmailTester} s=${s} />
    <//>`;
  }
  return html`<${Card} title="Bank emails" sub=${sub} action=${token ? html`<${Button} size="sm" variant="ghost" icon="refresh" loading=${refreshing} onClick=${refresh}>Refresh<//>` : null}>
    ${!token ? html`<div class="col gap-12">
      <p class="small" style="color:var(--ink-2)">Banks email an alert for most card and account transactions. Forward those emails to your own private Artha address and they’re recorded like SMS — duplicates of the same payment are skipped.</p>
      <div><${Button} icon="alternate_email" loading=${busy} onClick=${() => create(false)} data-test="email-create">Create my forwarding address<//></div>
    </div>` : html`<div class="col gap-12">
      <div><div class="field-label">Your private forwarding address</div><div class="mt-8"><${CopyBox} text=${address} label="Copy address" /></div></div>
      <div class="row wrap gap-16 xs muted">
        <span>Last email received: <b class="ink">${status.last_email_at ? `${timeAgo(status.last_email_at)} · ${EMAIL_RESULT[status.last_result] || status.last_result || ''}` : 'none yet'}</b></span>
        <span>Recorded from email: <b class="ink">${emailCount}</b></span>
      </div>
      ${confirm && html`<div class="callout pos" data-test="gmail-code"><${Icon} name="mark_email_read" /><span>Gmail sent a confirmation code: <b class="mono">${confirm.code || '—'}</b>${confirm.url ? html` · or <a href=${confirm.url} target="_blank" rel="noopener">confirm in Gmail</a>` : null}. Enter it in Gmail’s forwarding settings to finish.</span></div>`}
      <ol class="steps">
        <li><b>Gmail:</b> Settings → See all settings → <b>Forwarding and POP/IMAP</b> → Add a forwarding address → paste the address above. Gmail sends a code — it appears here (tap Refresh).</li>
        <li>In Gmail search, paste this, then <b>Show search options → Create filter → Forward it to</b> your Artha address:
          <div class="copy-row mt-8"><div class="code xs" style="word-break:break-all">${filter}</div><button class="icon-btn outlined" aria-label="Copy Gmail search" title="Copy Gmail search" onClick=${() => copyFilter(filter)}><${Icon} name=${copiedFilter ? 'check' : 'content_copy'} /></button></div></li>
        <li><b>Outlook:</b> Settings → Mail → Rules → Add new rule → <i>From</i> your bank’s address → <b>Redirect to</b> your Artha address (not “Forward to” — a forwarded email looks like it came from you).</li>
      </ol>
      <p class="xs muted">Only emails from known bank addresses are read; OTPs, statements and offers are ignored. Artha keeps the one alert sentence, never the email. Anyone who learns this address could send it fake alerts — make a new one if it leaks.</p>
      <div class="row wrap gap-8"><${Button} size="sm" variant="secondary" icon="autorenew" loading=${busy} onClick=${() => create(true)}>Make a new address<//></div>
    </div>`}
    <${EmailTester} s=${s} />
  <//>`;
}

function CaptureSection() {
  const s = useStore();
  const android = useAndroid();
  const plat = platform();
  const demo = s.mode === 'demo';
  const token = (s.profile && s.profile.ingest_token) || '';
  const smsTx = s.transactions.filter((t) => t.source === 'sms');
  const last = smsTx.reduce((m, t) => (!m || String(t.created_at || '') > String(m.created_at || '') ? t : m), null);
  const st = captureState({ s, android, plat, token, smsCount: smsTx.length, last });
  // SMS capture used to work but has gone quiet (permission revoked, app killed by battery saver…).
  const quietDays = last && last.created_at ? Math.floor((Date.now() - Date.parse(last.created_at)) / 864e5) : 0;
  const quiet = !demo && smsTx.length >= 5 && quietDays >= 3 ? quietDays : 0;

  return html`<div class="col gap-20">
    <section class=${`card capture-hero ${st.tone}`}>
      <div class="row gap-16 start">
        <span class="ch-icon"><${Icon} name=${st.icon} fill /></span>
        <div class="grow">
          <h3 class="card-title">${st.title}</h3>
          <p class="small mt-4" style="color:var(--ink-2)">${st.text}</p>
          ${st.action === 'allow' && html`<div class="mt-12"><${Button} icon="touch_app" onClick=${() => connectAndroid(token)}>Allow SMS access<//></div>`}
          ${st.action === 'signin' && html`<div class="mt-12"><${Button} icon="login" onClick=${signOut}>Sign in<//></div>`}
        </div>
      </div>
      <div class="row wrap gap-8 mt-16 flow">
        ${['Bank SMS', 'Artha reads it', 'Categorised & budgets checked', 'Shows up here'].map((t, i, a) => html`<span class="row gap-8"><${Badge} tone=${i === 1 ? 'brand' : undefined}>${t}<//>${i < a.length - 1 && html`<${Icon} name="arrow_forward" size=${16} class="faint" />`}</span>`)}
      </div>
    </section>

    ${plat === 'android-app' ? (!demo && html`<${ThisPhoneCard} android=${android} token=${token} />`) : html`<${SetUpPhoneCard} plat=${plat} token=${token} demo=${demo} />`}
    ${quiet > 0 ? html`<div class="callout warn" data-test="sms-quiet"><${Icon} name="sms_failed" /><span>No bank SMS recorded for ${quiet} days. If you turned off SMS access or the app was closed by battery saving, payments are being missed — check <b>This phone</b> above, or forward bank emails below as a backup.</span></div>` : null}
    <${EmailCaptureCard} />
    <${RecentCaptures} s=${s} />
    <${TryParser} s=${s} />
    <${AdvancedCapture} token=${token} demo=${demo} />
  </div>`;
}

function CategoriesSection() {
  const s = useStore();
  const groups = [['expense', 'Spending'], ['income', 'Income'], ['transfer', 'Transfers (not counted as spending)']];
  return html`<${Card} title="Categories" sub="Icons, colours, budgets and cut-back watchlists" action=${html`<${Button} size="sm" icon="add" onClick=${() => openModal('category')}>New category<//>`}>
    ${groups.map(([type, title]) => html`<div class="mb-16">
      <div class="label" style="padding:8px 10px">${title}</div>
      <div class="list">${s.categories.filter((c) => c.type === type && !c.archived).map((c) => html`<div class="list-row clickable" onClick=${() => openModal('category', { cat: c })}>
        <${CatIcon} cat=${c} size="sm" />
        <div class="grow"><b>${c.name}</b>${c.is_restricted && html` <${Badge} tone="gold" icon="track_changes">Watchlist<//>`}</div>
        <span class="small muted num">${c.monthly_limit ? `${money(c.monthly_limit)}/mo` : type === 'expense' ? 'No budget' : ''}</span>
        <${Icon} name="chevron_right" class="faint" />
      </div>`)}</div>
    </div>`)}
  <//>`;
}

function RulesSection() {
  const s = useStore();
  const catMap = new Map(s.categories.map((c) => [c.id, c]));
  const mine = s.rules.filter((r) => !r.is_default).sort((a, b) => (b.priority || 0) - (a.priority || 0));
  const builtIn = s.rules.filter((r) => r.is_default);
  const Row = ({ r }) => {
    const kws = splitPattern(r.pattern);
    const cat = catMap.get(r.category_id);
    return html`<div class="list-row clickable rule-row" onClick=${() => openModal('rule', { rule: r })}>
      <div class="grow" style="min-width:0">
        <div class="row wrap gap-6">${kws.slice(0, 6).map((k) => html`<code>${k}</code>`)}${kws.length > 6 && html`<span class="xs muted">+${kws.length - 6} more</span>`}</div>
      </div>
      <${Icon} name="arrow_forward" class="faint" size=${18} />
      ${cat ? html`<${Chip} color=${cat.color} icon=${cat.icon}>${cat.name}<//>` : html`<${Badge}>deleted<//>`}
    </div>`;
  };
  return html`<${Card} title="Auto-categorisation rules" sub="Keywords matched against the merchant, UPI ID and SMS text"
    action=${html`<div class="row wrap gap-8"><${Button} size="sm" variant="secondary" icon="auto_awesome" onClick=${applyRulesToUncategorized}>Apply to uncategorised<//><${Button} size="sm" icon="add" onClick=${() => openModal('rule')}>New rule<//></div>`}>
    <div class="callout brand mb-16"><${Icon} name="lightbulb" /><span>Tip: whenever you change a transaction's category, Artha offers to remember that merchant — rules build themselves as you go. Your rules always win over the built-in ones.</span></div>
    <div class="label" style="padding:4px 10px">Your rules (${mine.length})</div>
    ${mine.length ? html`<div class="list">${mine.map((r) => html`<${Row} r=${r} key=${r.id} />`)}</div>` : html`<p class="muted small" style="padding:8px 10px 16px">None yet — re-categorise a transaction or add a rule.</p>`}
    <div class="label" style="padding:16px 10px 4px">Built-in rules (${builtIn.length})</div>
    <div class="list">${builtIn.map((r) => html`<${Row} r=${r} key=${r.id} />`)}</div>
  <//>`;
}

function DataSection() {
  const s = useStore();
  const fileRef = useRef(null);
  async function onFile(file) {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const ok = await confirmDialog({ title: 'Restore this backup?', body: `This replaces everything currently in Artha with ${plural((data.transactions || []).length, 'transaction')} from ${String(data.exported_at || '').slice(0, 10) || 'the backup'}.`, confirmLabel: 'Restore', tone: 'danger' });
      if (ok) await importJSON(data);
    } catch (e) {
      toast(e.message || 'Could not read backup', { tone: 'error' });
    }
  }
  return html`<div class="col gap-20">
    <${Card} title="Import" sub="Bring in history from SMS or bank statements">
      <div class="row wrap gap-8">
        ${platform() === 'android-app' && html`<${Button} icon="history" onClick=${() => importFromPhone(90)}>Past SMS on this phone<//>`}
        <${Button} variant="secondary" icon="sms" onClick=${() => openModal('import', { tab: 'sms' })}>Paste SMS<//>
        <${Button} variant="secondary" icon="phone_android" onClick=${() => openModal('import', { tab: 'backup' })}>Android SMS backup<//>
        <${Button} variant="secondary" icon="table_chart" onClick=${() => openModal('import', { tab: 'csv' })}>Bank statement CSV<//>
        <${Button} variant="secondary" icon="monitoring" onClick=${() => navigate('/stocks')}>Broker holdings<//>
      </div>
    <//>
    <${Card} title="Export & backup" sub="Your data is yours — take it anywhere">
      <div class="row wrap gap-8">
        <${Button} variant="secondary" icon="data_object" onClick=${exportJSON}>Full backup (JSON)<//>
        <${Button} variant="secondary" icon="table_view" onClick=${exportCSV}>Transactions (CSV)<//>
        <${Button} variant="ghost" icon="restore" onClick=${() => fileRef.current && fileRef.current.click()}>Restore backup…<//>
        <input ref=${fileRef} type="file" accept=".json,application/json" class="hidden" onChange=${(e) => onFile(e.currentTarget.files[0])} />
      </div>
    <//>
    <${Card} title="Danger zone">
      <div class="row wrap gap-8">
        ${s.mode === 'demo' && html`<${Button} variant="secondary" icon="refresh" onClick=${async () => { if (await confirmDialog({ title: 'Reset demo data?', body: 'Regenerates fresh sample data.', confirmLabel: 'Reset' })) resetDemo(); }}>Reset demo data<//>`}
        <${Button} variant="danger" icon="delete_forever" onClick=${async () => { if (await confirmDialog({ title: 'Delete all data?', body: 'Removes every transaction, account, goal and recurring payment. Categories and rules are kept. Export a backup first!', confirmLabel: 'Delete everything', tone: 'danger' })) wipeAllData(); }}>Delete all data<//>
      </div>
    <//>
  </div>`;
}

function AccountSection() {
  const s = useStore();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  async function changePassword(e) {
    if (e) e.preventDefault();
    const next = {};
    if (!pw) next.pw = 'Type a new password';
    else if (pw.length < 8) next.pw = 'Use at least 8 characters';
    if (pw && pw2 !== pw) next.pw2 = "Passwords don't match";
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try { await auth.updatePassword(pw); setPw(''); setPw2(''); } catch (x) { setErrors({ pw: (x && x.message) || 'Could not update the password' }); } finally { setBusy(false); }
  }
  const clr = (k) => setErrors((x) => (x[k] ? { ...x, [k]: '' } : x));
  return html`<${Card} title="Account & security">
    <div class="col gap-16">
      <div class="row gap-12">
        <span class="avatar">${((s.profile && s.profile.name) || 'A').slice(0, 1).toUpperCase()}</span>
        <div class="grow"><b>${s.mode === 'demo' ? 'Demo account' : s.user && s.user.email}</b><div class="xs muted">${s.mode === 'demo' ? 'Sample data, stored only in this browser' : 'Signed in · your data syncs securely across your devices'}</div></div>
        <${Button} variant="secondary" icon="logout" onClick=${signOut}>Sign out<//>
      </div>
      ${s.mode === 'cloud' && html`<form class="col gap-12" noValidate onSubmit=${changePassword}>
        <div class="label">Change password</div>
        <div class="form-grid">
          <${Field} label="New password" htmlFor="acc-pw" error=${errors.pw}><input class="input" id="acc-pw" type="password" autocomplete="new-password" aria-invalid=${!!errors.pw} placeholder="At least 8 characters" value=${pw} onInput=${(e) => { setPw(e.currentTarget.value); clr('pw'); }} /><//>
          <${Field} label="Repeat new password" htmlFor="acc-pw2" error=${errors.pw2}><input class="input" id="acc-pw2" type="password" autocomplete="new-password" aria-invalid=${!!errors.pw2} value=${pw2} onInput=${(e) => { setPw2(e.currentTarget.value); clr('pw2'); }} /><//>
        </div>
        <div class="row" style="justify-content:flex-end"><${Button} type="submit" variant="secondary" icon="lock" loading=${busy}>Update password<//></div>
      </form>`}
      <div class="callout info"><${Icon} name="shield_lock" /><span>Your money data is private to your account. It travels encrypted, and nobody else signed in to Artha can see it. Artha never asks for your bank passwords, PINs or OTPs.</span></div>
    </div>
  <//>`;
}

export function Settings() {
  const { query } = useRoute();
  const section = SECTIONS.some((x) => x.id === query.section) ? query.section : 'profile';
  return html`<div class="page">
    <div class="settings-layout" style="display:grid;grid-template-columns:230px minmax(0,1fr);gap:24px;align-items:start">
      <nav class="settings-nav" aria-label="Settings sections">
        ${SECTIONS.map((x) => html`<a href=${`#/settings?section=${x.id}`} class=${section === x.id ? 'on' : ''}><${Icon} name=${x.icon} />${x.label}</a>`)}
      </nav>
      <div>
        <select class="select mb-16 show-sm" aria-label="Settings section" value=${section} onChange=${(e) => setQuery({ section: e.currentTarget.value })}>
          ${SECTIONS.map((x) => html`<option value=${x.id}>${x.label}</option>`)}
        </select>
        ${section === 'profile' && html`<${ProfileSection} />`}
        ${section === 'capture' && html`<${CaptureSection} />`}
        ${section === 'categories' && html`<${CategoriesSection} />`}
        ${section === 'rules' && html`<${RulesSection} />`}
        ${section === 'data' && html`<${DataSection} />`}
        ${section === 'account' && html`<${AccountSection} />`}
      </div>
    </div>
  </div>`;
}
