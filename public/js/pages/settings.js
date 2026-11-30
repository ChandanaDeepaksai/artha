// Settings: profile, SMS auto-capture, categories, rules, data, account.
import { html, useState, useMemo, useRef } from '../lib/ui.js';
import { Card, Icon, Button, Field, CatIcon, Badge, Segmented, Toggle, Chip, useCopy } from '../components/common.js';
import {
  useStore, openModal, updateProfile, updateSettings, regenerateToken, exportJSON, exportCSV, importJSON, resetDemo, wipeAllData,
  signOut, confirmDialog, applyRulesToUncategorized, auth, toast, today,
} from '../data/store.js';
import { useRoute, setQuery } from '../lib/router.js';
import { parseSms } from '../core/sms-parser.js';
import { buildTransaction, splitPattern } from '../core/categorize.js';
import { UPI_APPS } from '../core/defaults.js';
import { money, plural } from '../lib/format.js';
import { setOfferSms } from '../data/deals.js';

const SECTIONS = [
  { id: 'profile', label: 'Profile & preferences', icon: 'person' },
  { id: 'capture', label: 'SMS auto-capture', icon: 'bolt' },
  { id: 'categories', label: 'Categories', icon: 'category' },
  { id: 'rules', label: 'Auto-categorisation', icon: 'auto_awesome' },
  { id: 'data', label: 'Import, export & backup', icon: 'cloud_download' },
  { id: 'account', label: 'Account & security', icon: 'lock' },
];
const CURRENCIES = [['INR', 'en-IN', 'Indian Rupee (₹)'], ['USD', 'en-US', 'US Dollar ($)'], ['EUR', 'en-IE', 'Euro (€)'], ['GBP', 'en-GB', 'British Pound (£)'], ['AED', 'en-AE', 'UAE Dirham'], ['SGD', 'en-SG', 'Singapore Dollar'], ['AUD', 'en-AU', 'Australian Dollar'], ['CAD', 'en-CA', 'Canadian Dollar']];

function ProfileSection() {
  const s = useStore();
  const p = s.profile || {};
  const st = p.settings || {};
  const detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [f, setF] = useState({
    name: p.name || '', currency: p.currency || 'INR', month_start_day: p.month_start_day || 1, default_upi_app: p.default_upi_app || '',
    timezone: st.timezone || detectedTz, savings_target: Math.round((st.savings_target || 0.2) * 100), default_account_id: st.default_account_id || '',
  });
  const set = (x) => setF((o) => ({ ...o, ...x }));
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const cur = CURRENCIES.find((c) => c[0] === f.currency);
    await updateProfile({
      name: f.name.trim(), currency: f.currency, locale: cur ? cur[1] : 'en-IN', month_start_day: Number(f.month_start_day), default_upi_app: f.default_upi_app || null,
      settings: { ...st, timezone: f.timezone, savings_target: Number(f.savings_target) / 100, default_account_id: f.default_account_id || null },
    });
    setBusy(false);
  }
  return html`<${Card} title="Profile & preferences" sub="How Artha greets you and counts your money">
    <div class="form-grid">
      <${Field} label="Your name"><input class="input" id="set-name" value=${f.name} onInput=${(e) => set({ name: e.currentTarget.value })} /><//>
      <${Field} label="Currency"><select class="select" value=${f.currency} onChange=${(e) => set({ currency: e.currentTarget.value })}>${CURRENCIES.map(([c, , l]) => html`<option value=${c}>${l}</option>`)}</select><//>
      <${Field} label="Budget month starts on" hint="Set to your salary day to budget pay-cheque to pay-cheque"><select class="select" value=${f.month_start_day} onChange=${(e) => set({ month_start_day: e.currentTarget.value })}>
        ${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => html`<option value=${d}>${d === 1 ? '1st (calendar month)' : `Day ${d}`}</option>`)}</select><//>
      <${Field} label="Savings target" hint="Used for insights and your health score"><select class="select" value=${f.savings_target} onChange=${(e) => set({ savings_target: e.currentTarget.value })}>
        ${[10, 15, 20, 25, 30, 40, 50].map((v) => html`<option value=${v}>${v}% of income</option>`)}</select><//>
      <${Field} label="Main UPI app" hint="Tagged on UPI payments captured from SMS"><select class="select" value=${f.default_upi_app} onChange=${(e) => set({ default_upi_app: e.currentTarget.value })}>
        <option value="">Not set</option>${UPI_APPS.map((a) => html`<option value=${a}>${a}</option>`)}</select><//>
      <${Field} label="Default account for new entries"><select class="select" value=${f.default_account_id} onChange=${(e) => set({ default_account_id: e.currentTarget.value })}>
        <option value="">First bank account</option>${s.accounts.filter((a) => !a.archived).map((a) => html`<option value=${a.id}>${a.name}</option>`)}</select><//>
      <${Field} label="Time zone" class="full" hint=${`Detected: ${detectedTz}`}><input class="input" value=${f.timezone} onInput=${(e) => set({ timezone: e.currentTarget.value })} /><//>
    </div>
    <div class="row mt-20" style="justify-content:flex-end"><${Button} icon="check" loading=${busy} onClick=${save}>Save preferences<//></div>
  <//>`;
}

function CopyBox({ text, mask }) {
  const [copied, copy] = useCopy();
  const [show, setShow] = useState(!mask);
  return html`<div class="copy-row">
    <div class="code">${show ? text : `${text.slice(0, 6)}${'•'.repeat(18)}${text.slice(-4)}`}</div>
    ${mask && html`<button class="icon-btn outlined" aria-label=${show ? 'Hide' : 'Show'} onClick=${() => setShow(!show)}><${Icon} name=${show ? 'visibility_off' : 'visibility'} /></button>`}
    <button class="icon-btn outlined" aria-label="Copy" onClick=${() => copy(text)}><${Icon} name=${copied ? 'check' : 'content_copy'} /></button>
  </div>`;
}

function CaptureSection() {
  const s = useStore();
  const [platform, setPlatform] = useState('android');
  const [sample, setSample] = useState('Sent Rs.450.00 From HDFC Bank A/C *4521 To SWIGGY On 26/11/26 Ref 633012345678 Not You? Call 18002586161');
  const [chat, setChat] = useState((s.profile && s.profile.telegram_chat_id) || '');
  const token = (s.profile && s.profile.ingest_token) || '';
  const endpoint = `${location.origin}/api/ingest`;
  const full = `${endpoint}?token=${token}`;
  const demo = s.mode === 'demo';
  const parsed = useMemo(() => (sample.trim() ? parseSms(sample, { timeZone: s.profile?.settings?.timezone || undefined }) : null), [sample]);
  const built = parsed ? buildTransaction(parsed, { rules: s.rules, categories: s.categories, accounts: s.accounts, defaultUpiApp: s.profile && s.profile.default_upi_app, raw: sample }) : null;
  const cat = built && s.categories.find((c) => c.id === built.category_id);

  return html`<div class="col gap-20">
    <${Card} title="SMS auto-capture" sub="Every UPI (PhonePe, Google Pay, Paytm…) and card transaction, recorded automatically">
      <p class="small" style="color:var(--ink-2)">Banks send an SMS for every debit and credit — no matter which UPI app or card you used. A tiny automation on your phone forwards those SMS to your private Artha endpoint. Artha reads the amount, merchant, account and reference, files it under the right category, updates balances, checks your budgets and replies with an alert your phone can show instantly.</p>
      <div class="row wrap gap-8 mt-16">
        ${['Bank SMS', 'Phone automation', 'Artha API', 'Categorised + budget check', 'Alert on your phone'].map((t, i, a) => html`<span class="row gap-8"><${Badge} tone=${i === 2 ? 'brand' : undefined}>${t}<//>${i < a.length - 1 && html`<${Icon} name="arrow_forward" size=${16} class="faint" />`}</span>`)}
      </div>
      ${demo && html`<div class="callout warn mt-16"><${Icon} name="info" /><span>You're in demo mode. Auto-capture goes live once you deploy Artha with Supabase (see the README — about 10 minutes, free). You can still paste SMS from the <b>Import</b> button.</span></div>`}
    <//>

    <${Card} title="Your private endpoint" sub="Keep the capture key secret — anyone with it can add transactions to your account">
      <div class="col gap-12">
        <${Field} label="Endpoint URL with key (paste this into your phone automation)"><${CopyBox} text=${full} mask /><//>
        <${Field} label="Capture key"><${CopyBox} text=${token} mask /><//>
        <div class="row wrap gap-8">
          <${Button} variant="secondary" size="sm" icon="key" onClick=${async () => { if (await confirmDialog({ title: 'Generate a new capture key?', body: 'Your current phone automation stops working until you paste the new URL.', confirmLabel: 'Regenerate' })) regenerateToken(); }}>Regenerate key<//>
        </div>
      </div>
    <//>

    <${Card} title="Set up your phone" sub="One-time, about 3 minutes"
      action=${html`<${Segmented} options=${[{ value: 'android', label: 'Android', icon: 'android' }, { value: 'forwarder', label: 'SMS forwarder', icon: 'forward_to_inbox' }, { value: 'ios', label: 'iPhone', icon: 'phone_iphone' }]} value=${platform} onChange=${setPlatform} />`}>
      ${platform === 'android' && html`<ol class="steps">
        <li>Install <b>MacroDroid</b> from the Play Store (the free plan is enough).</li>
        <li>Tap <b>Add Macro</b> → Trigger <b>SMS Received</b> → <i>Any number</i>, content <i>Any</i>. (Artha ignores OTPs and promotions, so you don't need filters.)</li>
        <li>Add action <b>Connectivity → HTTP Request</b>: method <b>POST</b>, URL = your endpoint URL above, content type <b>application/json</b>, body:<div class="code mt-8">{"text": "<b>[SMS message]</b>", "sender": "<b>[SMS number]</b>"}</div><span class="xs muted">Insert the two values with MacroDroid's <i>Magic Text</i> button.</span></li>
        <li>Tick <b>Save HTTP response in variable</b>, then add action <b>Notification</b> showing that variable — you'll get messages like <i>"₹450 · Swiggy → Eating Out. ⚠️ Budget exceeded"</i>.</li>
        <li>Allow SMS permission and disable battery optimisation for MacroDroid. Send yourself a test using the box below.</li>
      </ol>`}
      ${platform === 'forwarder' && html`<ol class="steps">
        <li>Install an "SMS to URL / webhook forwarder" app (for example <b>SMS to URL Forwarder</b>, open source).</li>
        <li>Create a forwarding rule: sender <b>*</b> (or your bank sender IDs such as <code>HDFCBK</code>, <code>ICICIT</code>, <code>SBIUPI</code>).</li>
        <li>Webhook URL = your endpoint URL above. Keep the default JSON template — Artha understands <code>text</code>, <code>from</code> and <code>receivedStamp</code>.</li>
        <li>Optional: also set up Telegram alerts below so warnings reach you even though forwarder apps don't show replies.</li>
      </ol>`}
      ${platform === 'ios' && html`<ol class="steps">
        <li>Open <b>Shortcuts → Automation → New Automation → Message</b>.</li>
        <li><b>Message Contains</b>: <code>debited</code>, choose <b>Run Immediately</b>. (Create two more automations for <code>spent</code> and <code>credited</code> to cover all banks.)</li>
        <li>Action <b>Get Contents of URL</b>: URL = your endpoint URL above, Method <b>POST</b>, Request Body <b>JSON</b>, add field <code>text</code> = <i>Shortcut Input → Content</i>.</li>
        <li>Add <b>Get Dictionary Value</b> for key <code>message</code>, then <b>Show Notification</b> with the result — instant budget alerts on your lock screen.</li>
      </ol>`}
      <div class="callout info mt-16"><${Icon} name="shield" /><span>Only SMS text is sent — never OTPs' context, contacts or other data. Artha discards anything that isn't a completed transaction.</span></div>
      <div class="row between mt-16">
        <div><b>Save coupons from brand SMS</b><div class="xs muted">Opt-in: forward promo SMS from Swiggy, Zomato, Blinkit, etc. to Deals</div></div>
        <${Toggle} checked=${!!(s.profile && s.profile.settings && s.profile.settings.offerSms)} onChange=${(v) => { setOfferSms(v); updateSettings({ offerSms: v }); }} />
      </div>
    <//>

    <${Card} title="Test the parser" sub="Exactly what the server does with an SMS">
      <textarea class="textarea mono" rows="3" value=${sample} onInput=${(e) => setSample(e.currentTarget.value)} aria-label="Sample SMS"></textarea>
      ${sample.trim() && (built ? html`<div class="parsed-grid mt-16">
        <div><div class="k">Amount</div><div class="v">${money(built.amount, { decimals: built.amount % 1 ? 2 : 0 })}</div></div>
        <div><div class="k">Type</div><div class="v" style="text-transform:capitalize">${built.type}</div></div>
        <div><div class="k">Merchant</div><div class="v">${built.merchant}</div></div>
        <div><div class="k">Category</div><div class="v">${cat ? cat.name : 'Uncategorised'}</div></div>
        <div><div class="k">Account</div><div class="v">${built._account ? built._account.name : parsed.accountLast4 ? `••${parsed.accountLast4} (add this account)` : '—'}</div></div>
        <div><div class="k">Date</div><div class="v">${built.date}${built.time ? ` ${built.time}` : ''}</div></div>
        <div><div class="k">Method</div><div class="v">${built.method}${built.app ? ` · ${built.app}` : ''}</div></div>
        <div><div class="k">Reference</div><div class="v">${parsed.ref || '—'}</div></div>
        ${parsed.balance != null && html`<div><div class="k">Balance after</div><div class="v">${money(parsed.balance)}</div></div>`}
      </div>` : html`<div class="callout warn mt-16"><${Icon} name="block" /><span>Ignored — not a completed transaction (OTP, request, reminder or promotion).</span></div>`)}
    <//>

    <${Card} title="Telegram alerts (optional)" sub="Budget warnings as Telegram messages">
      <ol class="steps">
        <li>In Telegram, talk to <b>@BotFather</b> → <code>/newbot</code>, copy the bot token and add it to Vercel as <code>TELEGRAM_BOT_TOKEN</code>.</li>
        <li>Send any message to your new bot, then get your chat ID from <b>@userinfobot</b> and paste it here.</li>
      </ol>
      <div class="row gap-8 mt-16">
        <input class="input" placeholder="Chat ID, e.g. 123456789" value=${chat} onInput=${(e) => setChat(e.currentTarget.value)} />
        <${Button} variant="secondary" onClick=${() => updateProfile({ telegram_chat_id: chat.trim() || null })}>Save<//>
      </div>
    <//>
  </div>`;
}

function CategoriesSection() {
  const s = useStore();
  const groups = [['expense', 'Spending'], ['income', 'Income'], ['transfer', 'Transfers (not counted as spending)']];
  return html`<${Card} title="Categories" sub="Icons, colours, budgets and cut-back mode" action=${html`<${Button} size="sm" icon="add" onClick=${() => openModal('category')}>New category<//>`}>
    ${groups.map(([type, title]) => html`<div class="mb-16">
      <div class="label" style="padding:8px 10px">${title}</div>
      <div class="list">${s.categories.filter((c) => c.type === type && !c.archived).map((c) => html`<div class="list-row clickable" onClick=${() => openModal('category', { cat: c })}>
        <${CatIcon} cat=${c} size="sm" />
        <div class="grow"><b>${c.name}</b>${c.is_restricted && html` <${Badge} tone="gold" icon="no_food">Cut-back<//>`}</div>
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
    return html`<div class="list-row clickable" onClick=${() => openModal('rule', { rule: r })}>
      <div class="grow" style="min-width:0">
        <div class="row wrap gap-6">${kws.slice(0, 6).map((k) => html`<code>${k}</code>`)}${kws.length > 6 && html`<span class="xs muted">+${kws.length - 6} more</span>`}</div>
      </div>
      <${Icon} name="arrow_forward" class="faint" size=${18} />
      ${cat ? html`<${Chip} color=${cat.color} icon=${cat.icon}>${cat.name}<//>` : html`<${Badge}>deleted<//>`}
    </div>`;
  };
  return html`<${Card} title="Auto-categorisation rules" sub="Keywords matched against the merchant, UPI ID and SMS text"
    action=${html`<div class="row gap-8"><${Button} size="sm" variant="secondary" icon="auto_awesome" onClick=${applyRulesToUncategorized}>Apply to uncategorised<//><${Button} size="sm" icon="add" onClick=${() => openModal('rule')}>New rule<//></div>`}>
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
        <${Button} variant="secondary" icon="sms" onClick=${() => openModal('import', { tab: 'sms' })}>Paste SMS<//>
        <${Button} variant="secondary" icon="phone_android" onClick=${() => openModal('import', { tab: 'backup' })}>Android SMS backup<//>
        <${Button} variant="secondary" icon="table_chart" onClick=${() => openModal('import', { tab: 'csv' })}>Bank statement CSV<//>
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
  return html`<${Card} title="Account & security">
    <div class="col gap-16">
      <div class="row gap-12">
        <span class="avatar">${((s.profile && s.profile.name) || 'A').slice(0, 1).toUpperCase()}</span>
        <div class="grow"><b>${s.mode === 'demo' ? 'Demo account' : s.user && s.user.email}</b><div class="xs muted">${s.mode === 'demo' ? 'Data is stored only in this browser' : 'Synced securely with Supabase · row-level security on'}</div></div>
        <${Button} variant="secondary" icon="logout" onClick=${signOut}>Sign out<//>
      </div>
      ${s.mode === 'cloud' && html`<div class="row gap-8">
        <input class="input" type="password" placeholder="New password (min 8 characters)" value=${pw} onInput=${(e) => setPw(e.currentTarget.value)} autocomplete="new-password" />
        <${Button} variant="secondary" disabled=${pw.length < 8} onClick=${async () => { try { await auth.updatePassword(pw); setPw(''); } catch (e) { toast(e.message, { tone: 'error' }); } }}>Update<//>
      </div>`}
      <div class="callout info"><${Icon} name="shield_lock" /><span>Your data lives in your own Supabase project. Every table is protected by row-level security so only your signed-in account can read it. After creating your account, disable new sign-ups in Supabase to keep the app personal.</span></div>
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
