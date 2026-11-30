// Connections: Samsung Health and other apps through Health Connect (in the Artha Android app), Apple Health (a
// Shortcut that sends a daily summary), importing a file, reminders (phone, this browser, Telegram) and your data.
import { html, useEffect, useState } from '../../../js/lib/ui.js';
import {
  isAndroidApp, platform, onAndroid, healthInfo, requestHealth, openHealthSettings, phoneReminderInfo,
} from '../../../js/lib/android.js';
import { Card, Icon, Button, Badge, Toggle, Modal, useCopy, fmtDate, fmtNum } from '../kit.js';
import {
  useH, getH, syncHealthConnect, syncReminders, saveProfile, toast, openModal, closeModal, arthaAccount, importHealthRows,
  resetDemo, today,
} from '../store.js';
import { parseHealthCsv } from '../core/importers.js';

const APK = '../downloads/artha.apk';
// Health Connect data types as the Android app reports them (camelCase), with friendly names.
const LABELS = {
  steps: 'Steps', distance: 'Distance', activecalories: 'Active calories', activecaloriesburned: 'Active calories', totalcalories: 'Calories burned',
  totalcaloriesburned: 'Calories burned', basalmetabolicrate: 'Resting calories', heartrate: 'Heart rate', restingheartrate: 'Resting heart rate',
  sleep: 'Sleep', weight: 'Weight', bodyfat: 'Body fat', hydration: 'Water', exercise: 'Workouts', exercisesession: 'Workouts',
};
const label = (t) => LABELS[String(t).toLowerCase().replace(/[_-]+/g, '')]
  || String(t).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

/** '2026-11-30T21:00:00+05:30' → 'today 21:00' / 'tomorrow 07:00' / 'Mon 07:00' (or the text as given). */
export function whenNext(v) {
  const m = String(v || '').match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  if (!m) return String(v || '');
  const t = today();
  const tomorrow = new Date(`${t}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  if (m[1] === t) return `today ${m[2]}`;
  if (m[1] === tomorrow.toISOString().slice(0, 10)) return `tomorrow ${m[2]}`;
  return `${fmtDate(m[1], { weekday: true })} ${m[2]}`;
}

export function ago(ms) {
  if (!ms) return 'never';
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

function Step({ n, children }) {
  return html`<li><span class="h-step-n">${n}</span><span class="grow">${children}</span></li>`;
}

// ------------------------------------------------------------------ Health Connect (Android app)
function useHealthInfo() {
  const [info, setInfo] = useState(() => healthInfo());
  useEffect(() => {
    if (!isAndroidApp()) return undefined;
    const refresh = () => setInfo(healthInfo());
    const off = onAndroid((d) => { if (d && /health|resume/.test(String(d.type))) refresh(); });
    const vis = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', vis);
    return () => { off(); document.removeEventListener('visibilitychange', vis); };
  }, []);
  return [info, () => setInfo(healthInfo())];
}

function unavailableText(info) {
  const r = String((info && info.reason) || '').toLowerCase();
  if (info && info.message) return info.message;
  if (/sdk|old|version|android/.test(r)) {
    const v = { 33: '13', 32: '12L', 31: '12', 30: '11', 29: '10', 28: '9' }[Number(info.sdk)];
    return `Health Connect sync needs Android 14 or newer${v ? ` — this phone has Android ${v}` : ''}. You can still import a Samsung Health export file below.`;
  }
  if (/disabled|off|unavailable|not_installed|update/.test(r)) return 'Health Connect is switched off or needs an update on this phone. Open Settings → Security & privacy → Privacy → Health Connect, then come back.';
  return 'Health Connect isn’t available on this phone right now.';
}

function HealthConnectCard() {
  const s = useH();
  const [info, refresh] = useHealthInfo();
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const plat = platform();
  const granted = (info && info.granted) || [];
  const missing = (info && info.missing) || [];

  async function connect() {
    setBusy('connect');
    setErr('');
    try {
      const res = await requestHealth();
      refresh();
      if (!res || !(res.granted || []).length) { setErr('Nothing was allowed. Tap Connect again and switch on the data you want Artha to read.'); return; }
      const r = await syncHealthConnect({ days: 30 });
      toast(`Connected — brought in ${r.days} days${r.weights ? ` and ${r.weights} weigh-ins` : ''}`, { tone: 'success', icon: 'check_circle' });
    } catch (e) {
      setErr((e && e.message) || 'Couldn’t connect — please try again');
    } finally {
      setBusy('');
    }
  }
  async function syncNow() {
    setBusy('sync');
    setErr('');
    try {
      const r = await syncHealthConnect({ days: s.lastSync ? 7 : 30 });
      toast(r.days || r.weights || r.workouts ? `Updated ${r.days} days${r.weights ? `, ${r.weights} weigh-ins` : ''}${r.workouts ? `, ${r.workouts} workouts` : ''}` : 'Already up to date', { tone: 'success', icon: 'sync' });
    } catch (e) {
      setErr((e && e.message) || 'Couldn’t sync — please try again');
    } finally {
      setBusy('');
    }
  }

  let body;
  let state = 'off';
  if (!isAndroidApp()) {
    body = html`<p class="small muted mt-4">${plat === 'ios'
      ? 'Health Connect is for Android phones. On an iPhone, use Apple Health below.'
      : 'Health Connect works through the Artha app on your Android phone. Install it, open Health from its menu and tap Connect — that’s all.'}</p>
      ${plat !== 'ios' && html`<div class="row wrap gap-8 mt-12"><a class="btn btn-secondary btn-sm" href=${APK} download><${Icon} name="download" />Get the Android app</a></div>`}`;
  } else if (!info) {
    body = html`<p class="small muted mt-4">This version of the Artha app can’t read Health Connect yet. Update the app (version 1.3 or newer) and open this page again.</p>
      <div class="mt-12"><a class="btn btn-primary btn-sm" href=${APK} download><${Icon} name="download" />Update the app</a></div>`;
  } else if (!info.available) {
    state = 'na';
    body = html`<p class="small muted mt-4" data-test="hc-unavailable">${unavailableText(info)}</p>`;
  } else if (!granted.length) {
    body = html`<p class="small muted mt-4">Artha reads your steps, sleep, heart rate, weight, water and workouts — it never writes or shares anything. You choose exactly what to allow on the next screen.</p>
      <div class="row wrap gap-8 mt-12"><${Button} icon="link" loading=${busy === 'connect'} onClick=${connect} data-test="hc-connect">Connect Health Connect<//></div>`;
  } else {
    state = 'on';
    body = html`
      <div class="h-chips mt-8">${granted.map((t) => html`<${Badge} tone="pos" icon="check">${label(t)}<//>`)}</div>
      ${missing.length > 0 && html`<p class="xs muted mt-8">Not allowed: ${missing.map(label).join(', ')}. <button class="link-btn" onClick=${connect}>Allow more</button></p>`}
      ${info.history === false && html`<p class="xs muted mt-4">Health Connect shares up to 30 days from before you connected; everything after that keeps coming in.</p>`}
      <p class="small mt-12">Last updated <b data-test="hc-last">${ago(s.lastSync)}</b> · it also updates by itself whenever you open the app.</p>
      <div class="row wrap gap-8 mt-12">
        <${Button} size="sm" icon="sync" loading=${busy === 'sync'} onClick=${syncNow} data-test="hc-sync">Sync now<//>
        <${Button} size="sm" variant="secondary" icon="tune" onClick=${() => openHealthSettings()}>Manage permissions<//>
      </div>`;
  }
  return html`<${Card} class="h-conn-card" id="health-connect">
    <div class="h-conn">
      <span class="h-conn-icon" style="background:linear-gradient(135deg,#1a73e8,#34a853)"><${Icon} name="favorite" fill /></span>
      <div class="grow">
        <div class="row between wrap gap-8"><h3 class="card-title">Health Connect · Android</h3>${state === 'on' ? html`<${Badge} tone="pos" icon="check_circle">Connected<//>` : state === 'na' ? html`<${Badge} tone="warn">Not available<//>` : html`<${Badge}>Not connected<//>`}</div>
        <p class="card-sub">Samsung Health, Google Fit, Fitbit and most watches share into Health Connect — connect once and Artha gets all of them.</p>
        ${body}
        ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}
      </div>
    </div>
  <//>`;
}

function SamsungCard() {
  return html`<${Card} class="h-conn-card">
    <div class="h-conn">
      <span class="h-conn-icon" style="background:linear-gradient(135deg,#1428a0,#3d5afe)"><${Icon} name="monitor_heart" /></span>
      <div class="grow">
        <h3 class="card-title">Samsung Health</h3>
        <p class="card-sub">Steps, sleep, weight, heart rate, workouts and water from your Galaxy phone and Galaxy Watch.</p>
        <ol class="h-steps">
          <${Step} n="1">Open <b>Samsung Health</b> → tap <b>⋮</b> (or ☰) → <b>Settings</b> → <b>Health Connect</b>.<//>
          <${Step} n="2">Allow Samsung Health to <b>share</b> everything (steps, sleep, weight, exercise, heart rate, water).<//>
          <${Step} n="3">In the Artha app, open <b>Health → Connections</b> and tap <b>Connect Health Connect</b> above. Done — it updates by itself from now on.<//>
        </ol>
        <p class="xs muted mt-8">Google Fit, Fitbit and many other fitness apps can share into Health Connect the same way — look for “Health Connect” in that app’s settings.</p>
      </div>
    </div>
  <//>`;
}

// ------------------------------------------------------------------ Apple Health (Shortcut)
function AppleCard() {
  const s = useH();
  const [acct, setAcct] = useState(null);
  const [err, setErr] = useState('');
  const [copied, copy] = useCopy();
  useEffect(() => {
    if (s.mode !== 'cloud') return;
    arthaAccount().then((a) => setAcct(a || {})).catch((e) => setErr(e.message));
  }, [s.mode]);
  const token = acct && acct.ingest_token;
  const link = token ? `${location.origin}/api/health?token=${token}` : '';
  return html`<${Card} class="h-conn-card" id="apple-health">
    <div class="h-conn">
      <span class="h-conn-icon" style="background:linear-gradient(135deg,#ff2d55,#ff6b81)"><${Icon} name="favorite" fill /></span>
      <div class="grow">
        <h3 class="card-title">Apple Health · iPhone</h3>
        <p class="card-sub">A free Shortcuts automation sends today’s steps, weight and resting heart rate to Artha every night.</p>
        <div class="mt-12">
          <div class="label">Your private link</div>
          ${s.mode !== 'cloud'
            ? html`<p class="small muted mt-4">Sign in to Artha Health to get your private link.</p>`
            : link
              ? html`<div class="row gap-8 mt-4"><code class="h-code grow" data-test="apple-link">${link}</code><${Button} size="sm" variant="secondary" icon=${copied ? 'check' : 'content_copy'} onClick=${() => copy(link)}>${copied ? 'Copied' : 'Copy'}<//></div>
                <p class="xs muted mt-4">Keep it private — anyone with this link can add numbers to your health log.</p>`
              : acct ? html`<p class="small muted mt-4">Open <a href="../#/settings" target="_blank" rel="noopener">Artha → Settings</a> once to create your private link, then come back.</p>` : html`<p class="small muted mt-4">Loading…</p>`}
          ${err && html`<span class="field-error mt-4" role="alert">${err}</span>`}
        </div>
        <ol class="h-steps mt-12">
          <${Step} n="1">On your iPhone open <b>Shortcuts</b> → <b>Automation</b> → <b>+</b> → <b>Time of Day</b> → <b>10:00 PM</b>, <b>Daily</b> → <b>Run Immediately</b>.<//>
          <${Step} n="2">Add <b>Find Health Samples</b>: <b>Steps</b>, start date <b>is today</b>. Then add <b>Calculate Statistics</b> → <b>Sum</b>.<//>
          <${Step} n="3">Add <b>Find Health Samples</b> again for <b>Weight</b> (sort latest first, limit 1) and <b>Resting Heart Rate</b> (latest, limit 1).<//>
          <${Step} n="4">Add <b>Get Contents of URL</b>: paste your link, <b>Method POST</b>, <b>Request Body JSON</b> with fields
            <code>kind</code> = <code>daily</code>, <code>steps</code>, <code>weightKg</code>, <code>restingHr</code> (pick the results from steps 2–3) and <code>source</code> = <code>apple_health</code>.<//>
          <${Step} n="5">Tap the automation’s ▶ once to test — today’s steps appear here within a minute.<//>
        </ol>
        <p class="xs muted mt-8">iPhone only lets Shortcuts read Health while the phone is unlocked — if it was locked at 10 PM, the numbers come the next time it runs.</p>
      </div>
    </div>
  <//>`;
}

// ------------------------------------------------------------------ file import
function ImportCard() {
  return html`<${Card} class="h-conn-card">
    <div class="h-conn">
      <span class="h-conn-icon" style="background:linear-gradient(135deg,#6b7280,#9ca3af)"><${Icon} name="upload_file" /></span>
      <div class="grow">
        <h3 class="card-title">Import a file</h3>
        <p class="card-sub">Bring in your past weigh-ins and steps: a Samsung Health export or any spreadsheet saved as CSV with a date and a weight or steps column.</p>
        <p class="xs muted mt-8">Samsung Health → ⋮ → Settings → <b>Download personal data</b> → choose the file that has <b>weight</b> or <b>pedometer_day_summary</b> in its name.</p>
        <div class="mt-12"><${Button} size="sm" variant="secondary" icon="upload_file" onClick=${() => openModal('health-import')} data-test="open-import">Choose a file<//></div>
      </div>
    </div>
  <//>`;
}

function ImportModal() {
  const s = useH();
  const [name, setName] = useState('');
  const [res, setRes] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function pick(e) {
    const f = e.currentTarget.files && e.currentTarget.files[0];
    setErr('');
    setRes(null);
    if (!f) return;
    if (!/\.(csv|tsv|txt)$/i.test(f.name)) { setErr('Choose a .csv file (Excel: File → Save as → CSV)'); return; }
    if (f.size > 20 * 1024 * 1024) { setErr('That file is over 20 MB — export a shorter date range'); return; }
    const r = parseHealthCsv(await f.text(), { fileName: f.name, timeZone: (s.profile && s.profile.timezone) || 'Asia/Kolkata' });
    if (r.error) { setErr(r.error); return; }
    setName(f.name);
    setRes(r);
  }
  async function save() {
    setBusy(true);
    setErr('');
    try {
      const out = await importHealthRows(res);
      toast(`Imported ${fmtNum(out.weights)} weigh-ins and ${fmtNum(out.days)} days of steps`, { tone: 'success', icon: 'check_circle' });
      closeModal();
    } catch (e) {
      setErr((e && e.message) || 'Couldn’t import — please try again');
      setBusy(false);
    }
  }
  return html`<${Modal} title="Import weight or steps" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="upload" disabled=${!res} loading=${busy} onClick=${save} data-test="import-save">Import<//>`}>
    <div class="field">
      <label for="h-import-file">CSV file</label>
      <input id="h-import-file" class="input" type="file" accept=".csv,.tsv,.txt,text/csv" onChange=${pick} aria-invalid=${!!err} data-test="import-file" />
      ${err ? html`<span class="error" role="alert">${err}</span>` : html`<span class="hint">One weight per day is kept (the earliest reading). Steps never replace numbers your phone already sent.</span>`}
    </div>
    ${res && html`<div class="callout pos mt-12" data-test="import-preview"><${Icon} name="check_circle" />
      <div><b>${name}</b><div class="small">Found ${fmtNum(res.body.length)} weigh-ins and ${fmtNum(res.daily.length)} days of steps${res.from ? `, ${fmtDate(res.from, { year: true })} – ${fmtDate(res.to, { year: true })}` : ''}.${res.skipped ? ` ${fmtNum(res.skipped)} rows were skipped.` : ''}</div></div>
    </div>`}
  <//>`;
}

// ------------------------------------------------------------------ reminders
function RemindersCard() {
  const s = useH();
  const cfg = window.__ARTHA_CONFIG__ || {};
  const inApp = isAndroidApp();
  const [phone, setPhone] = useState(() => phoneReminderInfo());
  const [err, setErr] = useState('');
  const [tgErr, setTgErr] = useState('');
  const [acct, setAcct] = useState(null);
  const p = s.profile || {};
  useEffect(() => {
    if (!inApp) return undefined;
    const id = setInterval(() => setPhone(phoneReminderInfo()), 5000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => { if (s.mode === 'cloud' && cfg.telegram) arthaAccount().then((a) => setAcct(a || {})).catch(() => setAcct({})); }, [s.mode]);
  const medCount = s.meds.filter((m) => m.active !== false).length;

  function sendToPhone() {
    const ok = syncReminders();
    setPhone(phoneReminderInfo());
    toast(ok ? 'Reminders updated on this phone' : 'Couldn’t reach the app — update it and try again', { tone: ok ? 'success' : 'error', icon: ok ? 'notifications_active' : 'error' });
  }
  async function browser(on) {
    setErr('');
    if (on) {
      if (typeof Notification === 'undefined') { setErr('This browser can’t show notifications. Reminders will still pop up inside Artha Health while it’s open.'); }
      else {
        const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
        if (perm !== 'granted') { setErr('Notifications are blocked for this site — allow them in your browser’s site settings, then try again.'); return; }
      }
    }
    await saveProfile({ browserReminders: on }).catch(() => {});
  }
  async function telegram(on) {
    setTgErr('');
    if (on && s.mode !== 'cloud') { setTgErr('Sign in to get messages on Telegram.'); return; }
    if (on && acct && !acct.telegram_chat_id) { setTgErr('Connect Telegram in Artha → Settings → Alerts first, then switch this on.'); return; }
    await saveProfile({ telegram: on }).catch(() => {});
  }

  return html`<${Card} title="Reminders" sub="Medicines on time, water, your workout and a morning weigh-in" id="reminders">
    <div class="h-reminder-sum small">${medCount ? `${medCount} medicine${medCount === 1 ? '' : 's'} with reminders` : 'No medicines yet'} · change what you’re reminded about in <a href="#/profile">Profile & goals</a> and <a href="#/meds">Medicines</a>.</div>
    <div class="list mt-12">
      <div class="list-row">
        <${Icon} name="phone_android" />
        <div class="grow">
          <b>On your Android phone</b>
          ${!inApp
            ? html`<div class="small muted">The Artha app rings at the exact time — tap <b>Taken</b> or <b>Snooze</b> right from the notification.</div>`
            : !phone
              ? html`<div class="small muted">Update the Artha app to version 1.3 to get reminders on this phone.</div>`
              : html`<div class="small muted" data-test="phone-reminders">${s.mode !== 'cloud' ? 'The demo’s sample medicines don’t ring on your phone — sign in to get reminders for your own.' : `${fmtNum(phone.count || 0)} reminders set${phone.next ? ` · next ${whenNext(phone.next)}` : ''}`}</div>
                ${phone.notifications === false && html`<span class="field-error" role="alert">Notifications are off for Artha — turn them on in Android Settings → Apps → Artha → Notifications.</span>`}
                ${phone.exact === false && html`<span class="field-error" role="alert">Allow “Alarms & reminders” for Artha (Android Settings → Apps → Artha) so medicine reminders ring exactly on time.</span>`}`}
        </div>
        ${inApp && phone && s.mode === 'cloud' ? html`<${Button} size="sm" variant="secondary" icon="sync" onClick=${sendToPhone} data-test="send-reminders">Update<//>` : !inApp ? html`<a class="btn btn-ghost btn-sm" href=${APK} download><${Icon} name="download" />App</a>` : null}
      </div>
      ${!inApp && html`<div class="list-row">
        <${Icon} name="notifications" />
        <div class="grow">
          <b>In this browser</b>
          <div class="small muted">A reminder pops up while Artha Health is open in a tab.</div>
          ${err && html`<span class="field-error" role="alert">${err}</span>`}
        </div>
        <${Toggle} id="h-browser-rem" checked=${!!p.browserReminders} onChange=${browser} />
      </div>`}
      ${cfg.telegram && html`<div class="list-row">
        <${Icon} name="send" />
        <div class="grow">
          <b>Telegram</b>
          <div class="small muted">A short morning summary at 7:00 and medicine reminders as Telegram messages.</div>
          ${tgErr && html`<span class="field-error" role="alert">${tgErr}</span>`}
        </div>
        <${Toggle} id="h-telegram" checked=${!!p.telegram} onChange=${telegram} />
      </div>`}
    </div>
  <//>`;
}

// ------------------------------------------------------------------ your data
function DataCard() {
  const s = useH();
  function download() {
    const st = getH();
    const plans = Object.entries(st.plans || {}).map(([date, plan]) => ({ date, plan }));
    const data = { exported: new Date().toISOString(), profile: st.profile, weight: st.body, food: st.foods, workouts: st.workouts, medicines: st.meds, doses: st.medLogs, daily: st.daily, plans };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `artha-health-${today()}.json` });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  return html`<${Card} title="Your data" sub=${s.mode === 'demo' ? 'The demo’s sample data stays in this browser' : 'Saved in your own Artha account — only you can see it'}>
    <p class="small muted">Artha only reads from Samsung Health, Health Connect and Apple Health — it never writes to them or shares your data. AI features send only what they need (for example a meal photo) to this site’s AI provider.</p>
    <div class="row wrap gap-8 mt-12">
      <${Button} size="sm" variant="secondary" icon="download" onClick=${download}>Download my health data<//>
      ${s.mode === 'demo' && html`<${Button} size="sm" variant="ghost" icon="refresh" onClick=${resetDemo}>Restart the demo<//>`}
    </div>
  <//>`;
}

export default function Connect() {
  const plat = platform();
  const apple = html`<${AppleCard} />`;
  return html`<div class="page h-connect">
    <div class="grid">
      <div class="span-7 stack">
        ${plat === 'ios' && apple}
        <${HealthConnectCard} />
        <${SamsungCard} />
        ${plat !== 'ios' && apple}
      </div>
      <div class="span-5 stack">
        <${RemindersCard} />
        <${ImportCard} />
        <${DataCard} />
      </div>
    </div>
  </div>`;
}

export const MODALS = { 'health-import': ImportModal };
