// Connections: Gmail (LinkedIn's emails in, applications out), the phone, your LinkedIn data export, companies to watch, the
// form-filling helper and Telegram. Each says what it reads, what it doesn't, and how to turn it off.
import { html, useEffect, useState } from '../../../js/lib/ui.js';
import { isAndroidApp, platform, linkedInInfo, setLinkedInAlerts, openNotificationAccess, onAndroid, androidCall } from '../../../js/lib/android.js';
import { Card, Icon, Button, Badge, CopyRow, Modal, Toggle, Note, Steps, Step, useCopy } from '../kit.js';
import { useJ, gmailState, makeScript, disconnectGmail, checkConnector, saveSettings, jobsApi, confirmJ, toast, agoText, openModal, closeModal, saveImport, clearContacts, resetDemo, getJ, mainResumes, profileNow } from '../store.js';
import { readLinkedInExport } from '../core/importers.js';
import { alertSearch } from '../core/search-alert.js';
import { saveFile } from '../files.js';
import { buildHelper } from '../helper.js';
import { arr, plural, companyKey, uniq } from '../core/text.js';

const APK = '../downloads/artha.apk';
const Conn = ({ icon, color, title, sub, badge, id, children }) => html`<${Card} id=${id}><div class="j-conn"><span class="j-conn-i" style=${`background:${color}`}><${Icon} name=${icon} /></span><div class="grow"><div class="row between wrap gap-8"><h3 class="card-title">${title}</h3>${badge}</div><p class="card-sub">${sub}</p>${children}</div></div><//>`;

// ------------------------------------------------------------------ Gmail
function Gmail() {
  const s = useJ();
  const g = gmailState();
  const [script, setScript] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, copy] = useCopy();
  const https = location.protocol === 'https:' && !/^(?:localhost|127\.)/.test(location.hostname);
  useEffect(() => { if (g.id !== 'waiting') return undefined; const t = setInterval(checkConnector, 8000); return () => clearInterval(t); }, [g.id]);
  useEffect(() => { if (g.id === 'on' && script) { setScript(''); toast('Gmail is connected — your LinkedIn emails are being read', { icon: 'mark_email_read', tone: 'success', duration: 8000 }); } }, [g.id]);
  async function make() {
    if (g.id !== 'off' && !(await confirmJ({ title: 'Make a new script?', body: 'The script you’re using now stops working. Replace it in Google with the new one.', confirmLabel: 'Make a new one' }))) return;
    setBusy(true);
    try { setScript(await makeScript()); } catch (e) { toast(e.message, { tone: 'error' }); }
    setBusy(false);
  }
  const badge = { on: html`<${Badge} tone="pos" icon="check_circle">Connected<//>`, late: html`<${Badge} tone="warn" icon="warning">Quiet since ${agoText(g.at)}<//>`, waiting: html`<${Badge} tone="info">Waiting for the first run<//>`, off: html`<${Badge}>Not connected<//>` }[g.id];
  return html`<${Conn} id="gmail" icon="mail" color="linear-gradient(135deg,#d93025,#f28b82)" title="Gmail" badge=${badge}
    sub="Reads the emails LinkedIn sends you, and sends your applications from your own address. No password, and Artha never gets access to your mailbox.">
    ${s.mode === 'demo' ? html`<p class="small muted mt-8">The demo has no mailbox. Signed in, this takes about three minutes and works on its own after that.</p>` : ''}
    ${g.id === 'on' && html`<p class="small mt-8">Last check ${agoText(g.at)}${s.connector.saved ? ` · ${plural(s.connector.saved, 'LinkedIn and hiring email')} read so far` : ''}. It runs every 10 minutes, even with this page closed.</p>`}
    ${g.id === 'late' && html`<div class="mt-8"><${Note} tone="warn" icon="warning">Google may have paused the script. Open <a href="https://script.google.com/home" target="_blank" rel="noopener noreferrer">script.google.com</a>, choose your Artha project, and run <b>connectArtha</b> again. If it’s gone, make a new one below.<//></div>`}
    ${s.mode === 'cloud' && !https && html`<div class="mt-8"><${Note} tone="warn" icon="info">Open Artha on its own web address (https://…) to connect Gmail — Google can’t reach this one.<//></div>`}
    ${s.mode === 'cloud' && https && (script || g.id === 'waiting' ? html`
      <${Steps}>
        <${Step} n="1">${script ? html`Copy your private script. <div class="row wrap gap-8 mt-8"><${Button} size="sm" icon=${copied ? 'check' : 'content_copy'} onClick=${() => copy(script)} data-test="copy-script">${copied ? 'Copied' : 'Copy the script'}<//><button type="button" class="link-btn small" onClick=${() => openModal('see-script', { script })}>Read it first</button></div>` : html`You made a script but it hasn’t run yet. Lost it? <button type="button" class="link-btn" onClick=${make}>Make a new one</button>`}<//>
        <${Step} n="2">On a computer, open <a href="https://script.new" target="_blank" rel="noopener noreferrer"><b>script.new</b></a> with the Google account that gets your LinkedIn emails. Select everything in the editor, delete it, and paste. Press <b>Save</b> (the disk icon).<//>
        <${Step} n="3">Above the code, choose <b>connectArtha</b> in the drop-down and press <b>Run</b>.<//>
        <${Step} n="4">Google asks for permission. Because the script is your own and not from a store, it says <b>“Google hasn’t verified this app”</b> — press <b>Advanced</b>, then <b>Go to Untitled project</b>, and allow it.<//>
        <${Step} n="5">Come back here. This page says <b>Connected</b> within a minute, and the last 14 days of LinkedIn emails come in.<//>
      <//>
      <p class="xs muted mt-8"><${Icon} name="hourglass_top" size=${14} /> Watching for the first run…</p>`
    : html`<div class="row wrap gap-8 mt-12"><${Button} size=${g.id === 'off' ? '' : 'sm'} variant=${g.id === 'off' ? 'primary' : 'secondary'} icon="link" loading=${busy} onClick=${make} data-test="make-script">${g.id === 'off' ? 'Connect Gmail' : 'Make a new script'}<//>${g.id !== 'off' && html`<${Button} size="sm" variant="ghost" icon="link_off" onClick=${async () => { if (await confirmJ({ title: 'Disconnect Gmail?', body: 'New LinkedIn emails stop coming in and applications stop going out. Everything you have stays.', confirmLabel: 'Disconnect', tone: 'danger' })) disconnectGmail(); }}>Disconnect<//>`}</div>`)}
    <details class="mt-12 small"><summary>What it can and can’t do</summary><ul class="j-ul mt-8"><li>Reads only emails from linkedin.com and known hiring systems, Google Alerts about LinkedIn posts, and answers to applications Artha sent.</li><li>Sends only the applications you approve or your auto-apply rules allow. Each shows up in your Gmail’s Sent folder.</li><li>Never deletes, moves or marks anything. Sign-in codes are thrown away unread.</li><li>It runs inside your Google account. Delete it at script.google.com whenever you like.</li></ul></details>
  <//>`;
}
const SeeScript = ({ script }) => html`<${Modal} title="Your script" size="wide" onClose=${closeModal} footer=${html`<${Button} onClick=${closeModal}>Close<//>`}><p class="small muted mb-12">Keep it private: the key in it lets it talk to your Artha. Making a new one switches this one off.</p><textarea class="textarea mono" rows="22" readonly aria-label="Script">${script}</textarea><//>`;

function LinkedInMail() {
  return html`<${Conn} icon="notifications" color="linear-gradient(135deg,#0a66c2,#378fe9)" title="LinkedIn emails to switch on" sub="Artha can only read what LinkedIn sends you, so let it send more.">
    <${Steps}>
      <${Step} n="1"><a href="https://www.linkedin.com/mypreferences/d/categories/notifications" target="_blank" rel="noopener noreferrer"><b>LinkedIn → Settings → Notifications</b></a>: switch on <b>Email</b> for “Searching for a job”, “Messaging” and “Connecting with others”.<//>
      <${Step} n="2"><a href="https://www.linkedin.com/jobs/" target="_blank" rel="noopener noreferrer"><b>LinkedIn → Jobs → Job alerts</b></a>: make one per role and city, set to <b>daily, by email</b>. These bring in most of your matches.<//>
      <${Step} n="3">See a hiring post in your feed? Copy its text and press <b>Add a job</b>, or share a screenshot of it to <b>Artha Jobs</b> from your phone. If it has an email address, Artha can apply.<//>
    <//>
  <//>`;
}

/** Posts from people you don't know: a Google Alert per role, with the search written for you. */
function PostAlerts() {
  useJ();
  const p = profileNow();
  const roles = uniq([...arr(p.roles), ...mainResumes().map((r) => r.label)]).slice(0, 4);
  return html`<${Conn} icon="travel_explore" color="linear-gradient(135deg,#1a73e8,#8ab4f8)" title="Hiring posts from all of LinkedIn" badge=${html`<${Badge}>Optional<//>`} sub="Google notices many public hiring posts, also from people you don’t know. A free Google Alert emails them to you, and Artha lists the ones that fit.">
    <${Steps}>
      <${Step} n="1">Copy the search for a role. ${roles.length ? html`<div class="col gap-8 mt-8">${roles.map((r) => html`<${CopyRow} key=${r} label=${r} value=${alertSearch(r, arr(p.cities))} wide />`)}</div>` : html`<a href="#/resumes">Add a résumé first</a> and it’s written for you.`}<//>
      <${Step} n="2">Open <a href="https://www.google.com/alerts" target="_blank" rel="noopener noreferrer"><b>Google Alerts</b></a>, paste it, choose your Gmail under <b>Show options → Deliver to</b>, and press <b>Create alert</b>.<//>
      <${Step} n="3">With Gmail connected here, new posts show up under Jobs. Google finds some posts, not all, and shows only the start of each, so these always wait for your OK.<//>
    <//>
  <//>`;
}

// ------------------------------------------------------------------ phone
function Phone() {
  const s = useJ();
  const inApp = isAndroidApp();
  const [info, setInfo] = useState(() => linkedInInfo());
  useEffect(() => { if (!inApp) return undefined; const up = () => setInfo(linkedInInfo()); const off = onAndroid(up); document.addEventListener('visibilitychange', up); return () => { off(); document.removeEventListener('visibilitychange', up); }; }, []);
  let body;
  if (!inApp) body = platform() === 'ios' ? html`<p class="small muted mt-8">iPhones don’t let one app read another’s notifications. The emails cover the same news.</p>` : html`<p class="small muted mt-8">With the Artha app on your Android phone, LinkedIn’s notifications arrive the moment they appear — often before the email.</p><a class="btn btn-secondary btn-sm mt-12" href=${APK} download><${Icon} name="download" />Get the Android app</a>`;
  else if (!info) body = html`<p class="small muted mt-8">This version of the app can’t do that yet. Update it to 1.4 or newer.</p><a class="btn btn-primary btn-sm mt-12" href=${APK} download><${Icon} name="download" />Update the app</a>`;
  else if (s.mode === 'demo') body = html`<p class="small muted mt-8">Sign in to switch this on for your own LinkedIn.</p>`;
  else if (!info.connected) body = html`<p class="small muted mt-8">First connect the app to your account: open <a href="../#/settings">Artha → Settings → Auto-capture</a> and press Connect.</p>`;
  else body = html`<div class="mt-12"><${Toggle} id="c-phone" checked=${info.on && info.access} onChange=${(on) => { setLinkedInAlerts(on); if (on && !info.access) openNotificationAccess(); setTimeout(() => setInfo(linkedInInfo()), 400); }} label="Read LinkedIn’s notifications" /></div>
    ${info.on && !info.access && html`<div class="mt-8"><${Note} tone="warn" icon="notifications">Android needs one more step: on the screen that opens, switch on <b>Artha</b>. <button type="button" class="link-btn" onClick=${openNotificationAccess}>Open it</button><//></div>
    <details class="mt-8 small"><summary>The switch is grey, or says “Restricted setting”?</summary><p class="mt-8">Android does this for apps installed from a website. <button type="button" class="link-btn" onClick=${() => androidCall('openAppSettings')}>Open Artha’s app info</button>, tap <b>⋮</b> at the top right, choose <b>Allow restricted settings</b>, then come back and open the switch again.</p></details>`}
    <p class="xs muted mt-8">Artha looks only at notifications from the LinkedIn app. Other apps, and anything with a sign-in code, are ignored on the phone itself.</p>`;
  return html`<${Conn} icon="phone_android" color="linear-gradient(135deg,#0e5a4a,#5fae8f)" title="Your Android phone" sub="LinkedIn notifications as they happen, and posts you share from any app" badge=${inApp && info && info.on && info.access ? html`<${Badge} tone="pos" icon="check_circle">On<//>` : html`<${Badge}>Optional<//>`}>${body}<//>`;
}

// ------------------------------------------------------------------ LinkedIn data export
function DataExport() {
  const s = useJ();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function pick(e) {
    const f = e.currentTarget.files && e.currentTarget.files[0];
    e.currentTarget.value = '';
    if (!f) return;
    setErr('');
    setBusy(true);
    try { openModal('li-import', { data: readLinkedInExport(/\.csv$/i.test(f.name) ? { name: f.name, text: await f.text() } : new Uint8Array(await f.arrayBuffer())) }); } catch (x) { setErr(x.message); }
    setBusy(false);
  }
  return html`<${Conn} id="export" icon="group" color="linear-gradient(135deg,#b88a2e,#e9cf8f)" title="Your LinkedIn data" badge=${s.contacts.length ? html`<${Badge} tone="pos" icon="check">${plural(s.contacts.length, 'connection')}<//>` : html`<${Badge}>Optional<//>`} sub="Shows who you know at each company, and fills in applications you made before Artha.">
    <${Steps}><${Step} n="1"><a href="https://www.linkedin.com/mypreferences/d/download-my-data" target="_blank" rel="noopener noreferrer"><b>LinkedIn → Settings → Data privacy → Get a copy of your data</b></a>. In a browser (not the LinkedIn app), choose the <b>larger data archive</b> and request it.<//><${Step} n="2">LinkedIn emails you a link, usually within a day. Download it soon — the link stops working after about three days.<//><${Step} n="3">Choose the .zip here. It’s read on your device.<//><//>
    <div class="row wrap gap-8 mt-12"><label class="btn btn-secondary btn-sm"><${Icon} name="upload_file" />${busy ? 'Reading…' : 'Choose the file'}<input type="file" accept=".zip,.csv" class="hidden" onChange=${pick} data-test="export-file" /></label>${s.contacts.length > 0 && html`<${Button} size="sm" variant="ghost" onClick=${async () => { if (await confirmJ({ title: 'Remove your connections?', body: 'Artha forgets the names and companies. Your LinkedIn isn’t affected.', confirmLabel: 'Remove', tone: 'danger' })) clearContacts(); }}>Remove them<//>`}</div>
    ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}
  <//>`;
}
function ImportModal({ data }) {
  const [want, setWant] = useState({ contacts: true, applied: true, saved: true, skills: true });
  const [busy, setBusy] = useState(false);
  const rows = [['contacts', data.contacts.length, 'connection', 'To see who you know at a company'], ['applied', data.applied.length, 'past application', 'So nothing is applied to twice'], ['saved', data.saved.length, 'saved job', 'Added to Jobs → Saved'], ['skills', data.skills.length, 'skill', 'From your LinkedIn profile, counted when matching']].filter(([, n]) => n);
  return html`<${Modal} title="Bring in from LinkedIn" size="narrow" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} loading=${busy} disabled=${!rows.some(([k]) => want[k])} onClick=${async () => { setBusy(true); try { const r = await saveImport(data, want); closeModal(); toast(`Added ${[r.contacts && plural(r.contacts, 'connection'), r.applied && plural(r.applied, 'application'), r.saved && plural(r.saved, 'saved job'), r.skills && plural(r.skills, 'skill')].filter(Boolean).join(', ') || 'nothing new'}`, { tone: 'success', duration: 7000 }); } catch { setBusy(false); } }} data-test="import-save">Bring in<//>`}>
    <div class="col">${rows.map(([k, n, one, why]) => html`<div key=${k}><${Toggle} id=${`im-${k}`} checked=${want[k]} onChange=${(v) => setWant({ ...want, [k]: v })} label=${plural(n, one)} /><p class="xs muted" style="margin-left:50px">${why}</p></div>`)}</div>
  <//>`;
}

// ------------------------------------------------------------------ companies to watch
function Watch() {
  const s = useJ();
  const list = arr(s.settings.watch);
  const [v, setV] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  async function add(e) {
    e.preventDefault();
    const t = v.trim();
    if (t.length < 2) { setErr('Type a company name or paste its careers page link.'); return; }
    if (list.length >= 40) { setErr('That’s 40 companies — remove one first.'); return; }
    setBusy('add');
    setErr('');
    try {
      const { company } = await jobsApi(/^https?:/i.test(t) ? { action: 'company', url: t } : { action: 'company', name: t });
      if (list.some((w) => (w.token && w.token === company.token && w.ats === company.ats) || companyKey(w.name) === companyKey(company.name))) setErr(`You already watch ${company.name}.`);
      else { await saveSettings({ watch: [...list, company] }); setV(''); toast(`Watching ${company.name} — ${plural(company.jobs, 'opening')} right now`, { icon: 'visibility', tone: 'success' }); }
    } catch (x) { setErr(x.message); }
    setBusy('');
  }
  async function scan() {
    setBusy('scan');
    try { let found = 0; for (let i = 0; i < 4; i++) { const r = await jobsApi({ action: 'scan' }); found += r.found || 0; if (!r.more) break; } toast(found ? `${plural(found, 'new job')} that could fit you` : 'Nothing new that fits right now', { icon: 'travel_explore', tone: found ? 'success' : 'info' }); } catch (x) { setErr(x.message); }
    setBusy('');
  }
  return html`<${Conn} id="watch" icon="domain" color="linear-gradient(135deg,#3460a8,#8fb1e6)" title="Companies to watch" badge=${list.length ? html`<${Badge} tone="pos">${list.length} watched<//>` : html`<${Badge}>Optional<//>`} sub="Artha checks their careers pages once or twice a day and adds openings that fit — with the full description, before they reach LinkedIn alerts.">
    <form class="row gap-8 mt-12" onSubmit=${add}><input class="input" aria-label="Company name or careers link" placeholder="Company name or careers page link" value=${v} aria-invalid=${!!err} onInput=${(e) => { setV(e.currentTarget.value); setErr(''); }} data-test="watch-name" /><${Button} type="submit" variant="secondary" loading=${busy === 'add'}>Watch<//></form>
    ${err ? html`<span class="field-error mt-4" role="alert">${err}</span>` : html`<p class="xs muted mt-4">Works with companies on Greenhouse, Lever, Ashby, SmartRecruiters, Workable and Recruitee.</p>`}
    ${list.length > 0 && html`<div class="list mt-8">${list.map((w) => html`<div class="list-row" key=${w.name}><div class="grow"><b class="truncate">${w.name}</b><div class="xs muted">${w.system || 'Careers page'}${w.jobs != null ? ` · ${plural(w.jobs, 'opening')} when added` : ''}</div></div><button class="icon-btn sm" aria-label=${`Stop watching ${w.name}`} title="Stop watching" onClick=${() => saveSettings({ watch: list.filter((x) => x !== w) }).catch(() => {})}><${Icon} name="close" /></button></div>`)}</div>
      ${s.mode === 'cloud' && html`<${Button} size="sm" variant="ghost" icon="refresh" loading=${busy === 'scan'} onClick=${scan}>Check now<//>`}`}
  <//>`;
}

// ------------------------------------------------------------------ form helper
function Helper() {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  if (isAndroidApp()) return null;
  return html`<${Conn} id="helper" icon="edit_note" color="linear-gradient(135deg,#6b4fbb,#b9a5ec)" title="Form filler for company sites" badge=${html`<${Badge}>Optional<//>`} sub="A small Chrome or Edge extension that types your details, answers and résumé into a company’s application form when you click it. You check it and press Submit.">
    <${Steps}>
      <${Step} n="1"><${Button} size="sm" variant="secondary" icon="download" loading=${busy} onClick=${async () => { setBusy(true); try { saveFile('artha-form-filler.zip', await buildHelper(), 'application/zip'); setDone(true); } catch (e) { toast(e.message, { tone: 'error' }); } setBusy(false); }} data-test="helper-download">Download it<//> and unzip the folder.<//>
      <${Step} n="2">Open <b>chrome://extensions</b> (or edge://extensions), switch on <b>Developer mode</b>, press <b>Load unpacked</b> and choose the folder.<//>
      <${Step} n="3">Open a job here and press <b>Open the form</b>. On the form, click the Artha icon → <b>Fill this form</b>.<//>
    <//>
    <p class="xs muted mt-8">${done ? 'Made for this Artha address — download it again if your address changes. ' : ''}It works only when you click it, never presses Submit, and doesn’t run on LinkedIn.</p>
  <//>`;
}

function Telegram() {
  const s = useJ();
  const st = s.status || {};
  const [err, setErr] = useState('');
  if (s.mode === 'cloud' && !st.telegram) return null;
  const on = !(s.settings.notify && s.settings.notify.telegram === false) && !!st.telegramLinked;
  return html`<${Conn} icon="send" color="linear-gradient(135deg,#229ed9,#8fd0f0)" title="Telegram" badge=${on ? html`<${Badge} tone="pos" icon="check_circle">On<//>` : html`<${Badge}>Optional<//>`} sub="Strong matches, recruiter messages, applications that went out and a short morning list.">
    <div class="mt-12"><${Toggle} id="c-tg" checked=${on} onChange=${(v) => { setErr(''); if (s.mode === 'demo') { setErr('Sign in to get messages on Telegram.'); return; } if (v && !st.telegramLinked) { setErr('Connect Telegram in Artha → Settings → Alerts first, then switch this on.'); return; } saveSettings({ notify: { ...(s.settings.notify || {}), telegram: v } }).catch(() => {}); }} label="Send me messages" /></div>
    ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}
  <//>`;
}

function Data() {
  const s = useJ();
  return html`<${Card} title="Your data" sub=${s.mode === 'demo' ? 'The demo’s sample data stays in this browser' : 'Saved in your own Artha account — only you can see it'}>
    <p class="small muted">Résumés are read on your device. AI features, when you press them, send only that job and the lines they need to this site’s AI provider.</p>
    <div class="row wrap gap-8 mt-12"><${Button} size="sm" variant="secondary" icon="download" onClick=${() => { const j = getJ(); saveFile(`artha-jobs-${new Date().toLocaleDateString('en-CA')}.json`, JSON.stringify({ exported: new Date().toISOString(), profile: j.settings.profile, rules: j.settings.rules, watch: j.settings.watch, resumes: j.resumes.map((r) => ({ label: r.label, file: r.file_name, facts: r.parsed })), jobs: j.jobs, applications: j.applications, notices: j.notices, connections: j.contacts }, null, 2), 'application/json'); }}>Download my jobs data<//>${s.mode === 'demo' && html`<${Button} size="sm" variant="ghost" icon="refresh" onClick=${resetDemo}>Restart the demo<//>`}</div>
  <//>`;
}

export default function Connect() {
  return html`<div class="page"><div class="grid">
    <div class="span-7 stack"><${Gmail} /><${LinkedInMail} /><${PostAlerts} /><${DataExport} /></div>
    <div class="span-5 stack"><${Phone} /><${Watch} /><${Helper} /><${Telegram} /><${Data} /></div>
  </div></div>`;
}

export const MODALS = { 'li-import': ImportModal, 'see-script': SeeScript };
