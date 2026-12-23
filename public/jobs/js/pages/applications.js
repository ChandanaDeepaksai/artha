// Applications: the pipeline from "applied" to "offer" — with answers, interviews, follow-ups and everything that was sent.
import { html, useState } from '../../../js/lib/ui.js';
import { setQuery, navigate } from '../../../js/lib/router.js';
import { Card, Icon, Button, Badge, Empty, Field, Modal, AppBadge, METHODS, CopyButton, Segmented, Note } from '../kit.js';
import {
  useJ, getJ, queued, sentApps, dueFollowUps, setStage, updateApplication, removeApplication, cancelApplication, sendNow, editQueued, queueFollowUp, markFollowed, addApplication, openModal, closeModal, toast,
  whenText, agoText, canSend, profileNow, jobById, viewOf, jobsApi, aiReady, mainResumes,
} from '../store.js';
import { saveFile } from '../files.js';
import { STAGES, stageOf } from '../core/insights.js';
import { REPLY_LABELS } from '../core/linkedin.js';
import { followUpEmail, recruiterReply } from '../core/letters.js';
import { interviewIcs } from '../core/calendar.js';
import { jobFrom } from '../core/rows.js';
import { arr, cut, plural } from '../core/text.js';
import { Prep } from './prep.js';

const nameOf = (a) => `${a.title || 'Application'}${a.company ? ` at ${a.company}` : ''}`;
const parsedOf = (a) => ((getJ().resumes.find((r) => r.id === a.resume_id) || mainResumes()[0] || {}).parsed) || null;
const jobOf = (a) => { const row = a.job_id && jobById(a.job_id); return row ? jobFrom(row) : { title: a.title, company: a.company, person: '', url: '' }; };
const find = (id) => getJ().applications.find((a) => a.id === id);
const EVENT = { queued: 'schedule_send', sent: 'send', applied: 'send', viewed: 'visibility', follow: 'schedule_send', cancelled: 'block', interview: 'event', assessment: 'quiz', offer: 'celebration', rejected: 'block', bounce: 'error', stage: 'flag', note: 'edit_note' };

// ------------------------------------------------------------------ answering
/** A draft answer to a recruiter: pick what you want to say, change it, copy it. */
export function ReplyDraft({ message, person = '', job = null, parsed = null, attach = false, link = '', linkLabel = 'Open the conversation', start = 'yes' }) {
  useJ();
  const [tone, setTone] = useState(start);
  const [own, setOwn] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const d = recruiterReply({ message, person, job, profile: profileNow(), parsed, tone, attach });
  const text = own ?? d.text;
  return html`<div class="j-reply">
    <div class="row between wrap gap-8"><${Segmented} label="What to say" value=${tone} onChange=${(t) => { setTone(t); setOwn(null); }} options=${[{ value: 'yes', label: 'Interested' }, { value: 'interview', label: 'Fix a time' }, { value: 'later', label: 'Not now' }]} />
      ${aiReady() && html`<${Button} size="sm" variant="ghost" icon="auto_awesome" loading=${busy} onClick=${async () => { setBusy(true); setErr(''); try { const r = await jobsApi({ action: 'reply', draft: text, message }); setOwn(r.text); } catch (e) { setErr(e.message); } setBusy(false); }}>Polish<//>`}</div>
    <textarea class="textarea mt-8" rows="7" aria-label="Your answer" value=${text} onInput=${(e) => setOwn(e.currentTarget.value)}></textarea>
    ${d.missing.length > 0 && html`<p class="xs warn-text mt-4">They ask for ${d.missing.map((m) => m.label.toLowerCase()).join(', ')} — <a href="#/profile" onClick=${closeModal}>add it to your answers</a>.</p>`}
    ${err && html`<span class="field-error mt-4" role="alert">${err}</span>`}
    <div class="row wrap gap-8 mt-8"><${CopyButton} text=${text} variant="primary">Copy answer<//>${link && html`<a class="btn btn-secondary btn-sm" href=${link} target="_blank" rel="noopener noreferrer"><${Icon} name="open_in_new" />${linkLabel}</a>`}</div>
  </div>`;
}

function Timeline({ app }) {
  const ev = arr(app.events).filter((e) => e && e.at).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  if (!ev.length) return null;
  return html`<ol class="j-time">${ev.map((e, i) => html`<li key=${i}><span class="j-ic"><${Icon} name=${EVENT[e.type] || 'circle'} /></span><div><b>${REPLY_LABELS[e.type] && !['queued', 'sent'].includes(e.type) ? REPLY_LABELS[e.type] : e.text}</b>${REPLY_LABELS[e.type] && e.text && html`<div class="small muted">${cut(e.text, 220)}</div>`}<div class="xs muted">${agoText(e.at)}</div></div></li>`)}</ol>`;
}

const pad = (n) => String(n).padStart(2, '0');
const localInput = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function InterviewTime({ app }) {
  const [v, setV] = useState(app.interview_at ? localInput(app.interview_at) : '');
  const [err, setErr] = useState('');
  async function save() {
    const d = new Date(v);
    if (!v || Number.isNaN(d.getTime())) { setErr('Choose the day and time.'); return; }
    await updateApplication(app, { interview_at: d.toISOString(), stage: app.stage === 'offer' ? 'offer' : 'interview' }, `Interview set for ${whenText(d.toISOString())}`).catch(() => {});
    toast('Interview saved', { icon: 'event', tone: 'success' });
  }
  return html`<${Field} label="Interview" htmlFor="ap-when" error=${err}><div class="row wrap gap-8"><input id="ap-when" class="input" style="max-width:230px" type="datetime-local" value=${v} onInput=${(e) => { setV(e.currentTarget.value); setErr(''); }} data-test="interview-time" /><${Button} size="sm" variant="secondary" onClick=${save}>Save<//>
    ${app.interview_at && html`<${Button} size="sm" variant="ghost" icon="event" onClick=${() => saveFile('interview.ics', interviewIcs({ id: app.id, title: app.title, company: app.company, start: app.interview_at, notes: app.note }), 'text/calendar')}>Add to calendar<//>`}</div><//>`;
}

/** Everything about one application: used on the job page and in its own window. */
export function ApplicationDetail({ app: given }) {
  useJ();
  const app = find(given.id) || given;
  const [note, setNote] = useState(null);
  const [showMail, setShowMail] = useState(false);
  const sent = ['sent', 'done'].includes(app.status);
  const reply = app.last_reply;
  const resume = getJ().resumes.find((r) => r.id === app.resume_id);
  const thread = app.thread_id ? `https://mail.google.com/mail/u/0/#all/${app.thread_id}` : '';
  return html`<div class="j-app" data-test="application">
    ${app.status === 'queued' && html`<${Note} tone="info" icon="schedule_send"><b>${canSend() ? `Goes out ${whenText(app.send_after)}` : 'Waiting for your Gmail connection'}</b><div class="small">To ${app.to_email}${resume ? ` with your ${resume.label} résumé` : ''}${app.error ? ` · ${app.error}` : ''}</div>
      <div class="row wrap gap-8 mt-8"><${Button} size="sm" icon="send" onClick=${() => sendNow(app)}>Send now<//><${Button} size="sm" variant="secondary" icon="edit" onClick=${() => openModal('outgoing', { id: app.id })}>Change it<//><${Button} size="sm" variant="ghost" onClick=${() => cancelApplication(app)}>Cancel<//></div><//>`}
    ${app.status === 'sending' && html`<${Note} tone="info" icon="outbox"><b>Going out right now.</b><//>`}
    ${app.status === 'failed' && html`<${Note} tone="neg" icon="error"><b>Not delivered.</b><div class="small">${app.error || 'Gmail refused to send it.'}</div><div class="row wrap gap-8 mt-8"><${Button} size="sm" icon="edit" onClick=${() => openModal('outgoing', { id: app.id })}>Fix and send again<//></div><//>`}
    ${sent && html`<div class="row between wrap gap-8"><span class="small muted">${METHODS[app.method] ? METHODS[app.method].label : 'Applied'} · ${agoText(app.sent_at || app.created_at)}${resume ? ` · ${resume.label}` : ''}${app.auto ? ' · by auto-apply' : ''}</span>
      <select class="select j-stage" aria-label="Stage" value=${stageOf(app)} onChange=${(e) => setStage(app, e.currentTarget.value, STAGES.find((x) => x.id === e.currentTarget.value).label)} data-test="stage">${STAGES.map((x) => html`<option key=${x.id} value=${x.id}>${x.label}</option>`)}</select></div>`}
    ${reply && html`<div class="j-said mt-12"><div class="row between"><b>${REPLY_LABELS[reply.kind] || 'Answer'}</b><span class="xs muted">${agoText(reply.at)}</span></div><p>${cut(reply.text, 900)}</p>${thread && html`<a class="small" href=${thread} target="_blank" rel="noopener noreferrer">Open in Gmail</a>`}</div>
      ${!['rejected', 'bounce', 'received'].includes(reply.kind) && html`<div class="mt-12"><div class="label mb-8">Answer them</div><${ReplyDraft} message=${reply.text} person=${String(reply.from || '').replace(/<.*$/, '').replace(/"/g, '').replace(/\S+@\S+/, '').trim()} job=${jobOf(app)} parsed=${parsedOf(app)} link=${thread} linkLabel="Open in Gmail" start=${reply.kind === 'interview' ? 'interview' : 'yes'} /></div>`}`}
    ${sent && stageOf(app) !== 'rejected' && html`<div class="mt-16"><${InterviewTime} key=${app.interview_at || 'none'} app=${app} /></div>`}
    ${sent && ['applied', 'replied'].includes(stageOf(app)) && html`<div class="mt-12"><${Button} size="sm" variant="secondary" icon="schedule_send" onClick=${() => openModal('follow', { id: app.id })}>${app.followed_up_at ? 'Follow up again' : 'Write a follow-up'}<//></div>`}
    <div class="mt-16"><div class="label mb-8">History</div><${Timeline} app=${app} /></div>
    ${app.body && html`<div class="mt-12"><button type="button" class="link-btn small" onClick=${() => setShowMail(!showMail)}>${showMail ? 'Hide the email' : 'See the email'}</button>${showMail && html`<div class="j-said mt-8"><b>${app.subject}</b><p>${app.body}</p></div>`}</div>`}
    <div class="mt-12"><${Field} label="Notes" htmlFor=${`ap-note-${app.id}`}><textarea id=${`ap-note-${app.id}`} class="textarea" rows="2" placeholder="Who you spoke to, what they said…" value=${note ?? app.note} onInput=${(e) => setNote(e.currentTarget.value)} onBlur=${() => { if (note != null && note !== app.note) updateApplication(app, { note: cut(note, 4000) }).catch(() => {}); }}></textarea><//></div>
  </div>`;
}

const prepView = (app) => { const row = app.job_id && jobById(app.job_id); return row ? viewOf(row) : { job: { ...jobOf(app), skills: { must: [], nice: [] } }, resume: getJ().resumes.find((r) => r.id === app.resume_id) || mainResumes()[0], match: null }; };
function ApplicationModal({ id }) {
  useJ();
  const app = find(id);
  if (!app) return null;
  return html`<${Modal} title=${nameOf(app)} onClose=${closeModal} footer=${html`<${Button} variant="ghost" class="left" icon="delete" onClick=${async () => { closeModal(); await removeApplication(app); }}>Remove<//>${app.job_id && jobById(app.job_id) && html`<${Button} variant="secondary" onClick=${() => { closeModal(); navigate(`/job?id=${app.job_id}`); }}>Open the job<//>`}<${Button} onClick=${closeModal}>Done<//>`}><${ApplicationDetail} app=${app} />${stageOf(app) === 'interview' && html`<div class="mt-16"><${Prep} view=${prepView(app)} /></div>`}<//>`;
}

function Outgoing({ id }) {
  const app = find(id);
  const [f, setF] = useState(() => (app ? { to_email: app.to_email || '', subject: app.subject, body: app.body } : {}));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!app) return null;
  const failed = app.status === 'failed';
  async function save() {
    if (!/^[a-z0-9._%+-]+@([a-z0-9-]+\.)+[a-z]{2,24}$/i.test(f.to_email.trim())) { setErr('That email address doesn’t look right.'); return; }
    setBusy(true);
    try { await editQueued(app, { to_email: f.to_email.trim().toLowerCase(), subject: f.subject, body: f.body, ...(failed ? { status: 'queued', error: null, thread_id: null, last_reply: null, send_after: new Date().toISOString() } : {}) }); closeModal(); } catch { setBusy(false); }
  }
  const field = (k, label, el) => html`<${Field} label=${label} htmlFor=${`og-${k}`} error=${k === 'to_email' ? err : ''}>${el}<//>`;
  return html`<${Modal} title=${failed ? 'Fix and send again' : 'Check the email'} onClose=${closeModal} footer=${html`${!failed && html`<${Button} variant="ghost" class="left" onClick=${async () => { await cancelApplication(app); closeModal(); }}>Don’t send it<//>`}<${Button} variant="ghost" onClick=${closeModal}>Close<//><${Button} loading=${busy} onClick=${save}>${failed ? 'Send again' : 'Save changes'}<//>`}>
    <p class="small muted mb-12">${nameOf(app)}${failed ? '' : ` · goes out ${whenText(app.send_after)}`}</p>
    <div class="col">${field('to_email', 'To', html`<input id="og-to_email" class="input" type="email" value=${f.to_email} aria-invalid=${!!err} onInput=${(e) => { setF({ ...f, to_email: e.currentTarget.value }); setErr(''); }} />`)}${field('subject', 'Subject', html`<input id="og-subject" class="input" value=${f.subject} onInput=${(e) => setF({ ...f, subject: e.currentTarget.value })} />`)}${field('body', 'Message', html`<textarea id="og-body" class="textarea" rows="13" value=${f.body} onInput=${(e) => setF({ ...f, body: e.currentTarget.value })}></textarea>`)}</div>
  <//>`;
}

function FollowUp({ id }) {
  const app = find(id);
  const draft = app ? followUpEmail({ job: jobOf(app), application: app, profile: profileNow(), parsed: parsedOf(app) }) : { subject: '', body: '' };
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState(false);
  if (!app) return null;
  const mail = app.method === 'email' && app.to_email;
  return html`<${Modal} title="Follow up" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Close<//>${mail && canSend()
    ? html`<${Button} icon="send" loading=${busy} onClick=${async () => { setBusy(true); try { await queueFollowUp(app, { subject: draft.subject, body }); closeModal(); } catch { setBusy(false); } }} data-test="follow-send">Send in the same thread<//>`
    : html`<${CopyButton} text=${body} size="">Copy<//><${Button} onClick=${async () => { await markFollowed(app); closeModal(); toast('Noted — Artha won’t suggest it again', { tone: 'success' }); }}>I sent it<//>`}`}>
    <p class="small muted mb-12">${nameOf(app)} · applied ${agoText(app.sent_at || app.created_at)}. ${mail ? `Goes to ${app.to_email}.` : 'Send it to the recruiter or hiring manager on LinkedIn.'}</p>
    <textarea class="textarea" rows="10" aria-label="Message" value=${body} onInput=${(e) => setBody(e.currentTarget.value)}></textarea>
  <//>`;
}

function LogApplication() {
  const [f, setF] = useState({ title: '', company: '', method: 'linkedin', date: new Date().toLocaleDateString('en-CA'), resumeId: '' });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k, v) => { setF({ ...f, [k]: v }); setErrors({}); };
  async function save() {
    const e = {};
    if (!f.title.trim()) e.title = 'Type the job title';
    if (!f.company.trim()) e.company = 'Type the company';
    if (f.date > new Date().toLocaleDateString('en-CA')) e.date = 'That date is in the future';
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try { await addApplication({ ...f, resumeId: f.resumeId || null }); closeModal(); toast('Added to your applications', { tone: 'success' }); } catch { setBusy(false); }
  }
  return html`<${Modal} title="Add an application" size="narrow" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} loading=${busy} onClick=${save} data-test="log-save">Add<//>`}>
    <p class="small muted mb-12">For applications you made elsewhere. LinkedIn’s “application sent” emails are added by themselves.</p>
    <div class="form-grid">
      <${Field} label="Job title" htmlFor="la-t" error=${errors.title}><input id="la-t" class="input" value=${f.title} aria-invalid=${!!errors.title} onInput=${(e) => set('title', e.currentTarget.value)} /><//>
      <${Field} label="Company" htmlFor="la-c" error=${errors.company}><input id="la-c" class="input" value=${f.company} aria-invalid=${!!errors.company} onInput=${(e) => set('company', e.currentTarget.value)} /><//>
      <${Field} label="Where" htmlFor="la-m"><select id="la-m" class="select" value=${f.method} onChange=${(e) => set('method', e.currentTarget.value)}>${['linkedin', 'site', 'email', 'form', 'other'].map((m) => html`<option value=${m} key=${m}>${METHODS[m].label}</option>`)}</select><//>
      <${Field} label="When" htmlFor="la-d" error=${errors.date}><input id="la-d" class="input" type="date" value=${f.date} onInput=${(e) => set('date', e.currentTarget.value)} /><//>
      <${Field} label="Résumé used" htmlFor="la-r" class="full"><select id="la-r" class="select" value=${f.resumeId} onChange=${(e) => set('resumeId', e.currentTarget.value)}><option value="">Not sure</option>${mainResumes().map((r) => html`<option value=${r.id} key=${r.id}>${r.label}</option>`)}</select><//>
    </div>
  <//>`;
}

function AppRow({ app, action }) {
  const reply = app.last_reply;
  return html`<div class="j-row as-btn" role="button" tabindex="0" onClick=${() => openModal('application', { id: app.id })} onKeyDown=${(e) => { if (e.key === 'Enter') openModal('application', { id: app.id }); }} data-test="app-row">
    <span class=${`j-ic ${app.stage === 'interview' || app.stage === 'offer' ? 'gold' : app.status === 'failed' ? 'neg' : ''}`}><${Icon} name=${app.kind === 'follow' ? 'schedule_send' : (METHODS[app.method] || METHODS.other).icon} /></span>
    <span class="grow"><b class="j-row-t">${app.kind === 'follow' ? 'Follow-up: ' : ''}${app.title}</b><span class="j-row-c">${app.company}<span class="muted"> · ${['queued', 'sending'].includes(app.status) ? (canSend() ? `goes out ${whenText(app.send_after)}` : 'waiting for Gmail') : agoText(app.sent_at || app.created_at)}${app.interview_at && Date.parse(app.interview_at) > Date.now() ? ` · interview ${whenText(app.interview_at)}` : ''}</span></span>
      ${reply && reply.kind !== 'received' && html`<span class="xs muted truncate" style="display:block">“${cut(reply.text, 110)}”</span>`}</span>
    ${app.auto && html`<${Badge} icon="bolt">Auto<//>`}${action || html`<${AppBadge} app=${app} />`}
  </div>`;
}

export default function Applications({ query }) {
  useJ();
  const sent = sentApps();
  const by = Object.fromEntries(STAGES.map((x) => [x.id, sent.filter((a) => stageOf(a) === x.id)]));
  const out = queued();
  const due = dueFollowUps();
  const show = by[query.show] || ['out', 'follow'].includes(query.show) ? query.show : 'all';
  const list = show === 'out' ? out : show === 'follow' ? due : show === 'all' ? [...out, ...getJ().applications.filter((a) => a.status === 'failed' && a.kind !== 'follow'), ...sent] : by[show];
  const [limit, setLimit] = useState(50);
  const pick = (id) => { setLimit(50); setQuery({ show: show === id || id === 'all' ? null : id }); };
  return html`<div class="page">
    <div class="j-pipe">${STAGES.map((x) => html`<button type="button" key=${x.id} class=${`${x.id} ${show === x.id ? 'on' : ''}`} onClick=${() => pick(x.id)} data-test=${`stage-${x.id}`}><${Icon} name=${x.icon} /><b class="num">${by[x.id].length}</b><span>${x.label}</span></button>`)}</div>
    <div class="toolbar mt-16">
      <div class="j-tabs grow" role="tablist">${[['all', 'All', sent.length + out.length], ['out', 'Going out', out.length], ['follow', 'To follow up', due.length]].map(([id, label, n]) => html`<button type="button" role="tab" aria-selected=${show === id} class=${show === id ? 'on' : ''} key=${id} onClick=${() => pick(id)}>${label}<span class="num">${n}</span></button>`)}</div>
      <${Button} variant="secondary" icon="add" onClick=${() => openModal('log-application')} data-test="log-application">Add one<//>
    </div>
    <${Card} class="tight">${list.length ? html`<div class="j-list">${list.slice(0, limit).map((a) => html`<${AppRow} key=${a.id} app=${a} action=${show === 'follow' ? html`<${Button} size="sm" variant="secondary" onClick=${(e) => { e.stopPropagation(); openModal('follow', { id: a.id }); }}>Write<//>` : null} />`)}</div>${list.length > limit && html`<div class="center mt-12"><${Button} variant="secondary" onClick=${() => setLimit(limit + 50)}>Show more<//></div>`}`
    : html`<${Empty} icon="assignment_turned_in" title=${show === 'follow' ? 'Nobody to follow up with' : show === 'all' ? 'No applications yet' : 'Nothing here right now'}>${show === 'all' ? 'Emails Artha sends, and applications LinkedIn confirms by email, show up here by themselves.' : show === 'follow' ? 'Artha suggests it when an application has been quiet for a week.' : ''}<//>`}<//>
    ${show === 'follow' && due.length > 0 && html`<p class="xs muted mt-12">${plural(due.length, 'application')} without an answer. One short nudge is normal; two is the most.</p>`}
  </div>`;
}

export const MODALS = { application: ApplicationModal, outgoing: Outgoing, follow: FollowUp, 'log-application': LogApplication };
