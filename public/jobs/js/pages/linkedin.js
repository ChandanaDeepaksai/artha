// LinkedIn: everything LinkedIn told you by email or on your phone, sorted, with a drafted answer for every recruiter.
import { html, useMemo, useState } from '../../../js/lib/ui.js';
import { setQuery } from '../../../js/lib/router.js';
import { Card, Icon, Button, Badge, Empty, Field, Modal, Note, Score, CopyButton } from '../kit.js';
import { useJ, setHandled, allViews, openModal, closeModal, agoText, mainResumes, gmailState, addJob, toast } from '../store.js';
import { KINDS, appStatusText, readLinkedInEmail, recruiterScore } from '../core/linkedin.js';
import { parseJob } from '../core/jobpost.js';
import { arr, cut, norm, plural, sameCompany } from '../core/text.js';
import { ReplyDraft } from './applications.js';

const TONE = { message: 'info', job_alert: '', application: 'gold', network: '', post: '', profile: '', other: '' };
const HOME = { message: 'https://www.linkedin.com/messaging/', network: 'https://www.linkedin.com/mynetwork/invitation-manager/received/', job_alert: 'https://www.linkedin.com/jobs/', application: 'https://www.linkedin.com/my-items/saved-jobs/?cardType=APPLIED', post: 'https://www.linkedin.com/notifications/', profile: 'https://www.linkedin.com/me/profile-views/', other: 'https://www.linkedin.com/notifications/' };

/** Jobs from an alert, matched to your list by their "Title — Company" lines. */
function jobsIn(n) {
  if (!n.jobs || !n.body) return [];
  const views = allViews();
  return n.body.split('\n').map((l) => { const [title, company = ''] = l.split(' — '); return views.find((v) => norm(v.job.title) === norm(title) && (!company || sameCompany(v.job.company, company))); }).filter(Boolean);
}
/** "Engineering Manager at Nimbus Analytics" → open jobs you have there. */
function jobsAtTheirCompany(n) {
  const m = /\b(?:at|@)\s+([A-Z][\w&.'’ -]{1,60})/.exec(n.role || '');
  return m ? allViews().filter((v) => ['new', 'saved'].includes(v.row.status) && sameCompany(v.job.company, m[1])).slice(0, 2) : [];
}
const titleOf = (n) => (n.application && ['applied', 'viewed', 'rejected', 'update'].includes(n.application.status) ? appStatusText(n.application) : n.title);

function Notice({ n, open, onToggle }) {
  const k = KINDS[n.kind] || KINDS.other;
  const jobs = useMemo(() => (open ? jobsIn(n) : []), [open, n]);
  const theirs = useMemo(() => (open && n.role ? jobsAtTheirCompany(n) : []), [open, n]);
  const about = n.kind === 'message' ? parseJob(n.body) : null;
  const link = n.url || HOME[n.kind];
  return html`<div class=${`j-notice ${open ? 'open' : ''} ${n.important && !n.handled ? 'todo' : ''}`} data-test=${`notice-${n.kind}`}>
    <button type="button" class="j-notice-h" aria-expanded=${open} onClick=${onToggle}>
      <span class=${`j-ic ${TONE[n.kind]}`}><${Icon} name=${k.icon} /></span>
      <span class="grow"><b class="truncate">${n.person || titleOf(n)}</b><span class="small muted truncate" style="display:block">${n.person ? n.role || k.one : ''}${n.person && n.body ? ' · ' : ''}${n.person || n.kind === 'job_alert' ? cut(n.body.split('\n')[0], 120) : cut(n.body, 120)}</span></span>
      ${n.recruiter && html`<${Badge} tone="gold">Recruiter<//>`}${n.jobs > 0 && html`<${Badge}>${plural(n.jobs, 'job')}<//>`}<span class="xs muted">${agoText(n.at)}</span><${Icon} name=${open ? 'expand_less' : 'expand_more'} class="faint" />
    </button>
    ${open && html`<div class="j-notice-b">
      ${n.body && n.kind !== 'job_alert' && html`<p class="j-said-p">${n.body}</p>`}
      ${jobs.length > 0 && html`<div class="j-list">${jobs.map((v) => html`<a class="j-row" key=${v.job.id} href=${`#/job?id=${v.job.id}`}><${Score} match=${v.match} size=${38} /><span class="grow"><b class="j-row-t">${v.job.title}</b><span class="j-row-c">${v.job.company}</span></span><${Icon} name="chevron_right" class="faint" /></a>`)}</div>`}
      ${n.jobs > jobs.length && jobs.length > 0 && html`<a class="small" href="#/jobs?show=all">and ${n.jobs - jobs.length} more in Jobs</a>`}
      ${theirs.length > 0 && html`<${Note} tone="brand" icon="lightbulb">${n.person ? n.person.split(' ')[0] : 'They'} work${n.person ? 's' : ''} at ${theirs[0].job.company}, where you have a match: ${theirs.map((v) => html`<a key=${v.job.id} href=${`#/job?id=${v.job.id}`}>${v.job.title} (${v.match ? v.match.score : '–'}%)</a> `)}<//>`}
      ${n.kind === 'message' && html`<${ReplyDraft} message=${n.body} person=${n.person} job=${about && about.title ? { title: about.title, company: about.company || '' } : null} parsed=${(mainResumes()[0] || {}).parsed} link=${link} linkLabel="Open on LinkedIn" />`}
      ${n.application && n.application.applicationId && html`<${Button} size="sm" variant="secondary" onClick=${() => openModal('application', { id: n.application.applicationId })}>Open the application<//>`}
      <div class="row wrap gap-8 mt-12">
        ${n.kind !== 'message' && html`<a class="btn btn-secondary btn-sm" href=${link} target="_blank" rel="noopener noreferrer"><${Icon} name="open_in_new" />Open on LinkedIn</a>`}
        <${Button} size="sm" variant=${n.handled ? 'ghost' : 'secondary'} icon=${n.handled ? 'undo' : 'check'} onClick=${() => setHandled(n.id, !n.handled)} data-test="notice-done">${n.handled ? 'Mark as new' : 'Done'}<//>
      </div>
    </div>`}
  </div>`;
}

export default function LinkedIn({ query }) {
  const s = useJ();
  const [open, setOpen] = useState(null);
  const [limit, setLimit] = useState(40);
  const [text, setText] = useState('');
  const q = norm(text);
  const todo = s.notices.filter((n) => n.important && !n.handled);
  const kinds = Object.entries(KINDS).map(([id, k]) => [id, k.label, s.notices.filter((n) => n.kind === id).length]).filter(([, , n]) => n);
  const show = query.kind === 'todo' || query.kind === 'all' || KINDS[query.kind] ? query.kind : todo.length ? 'todo' : 'all';
  const list = [...s.notices].filter((n) => (show === 'todo' ? n.important && !n.handled : show === 'all' ? true : n.kind === show)).filter((n) => !q || norm(`${n.title} ${n.person} ${n.role} ${n.body} ${(n.application || {}).company || ''}`).includes(q)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const g = gmailState();
  return html`<div class="page">
    <div class="j-tabs" role="tablist">${[['todo', 'Needs you', todo.length], ['all', 'Everything', s.notices.length], ...kinds].map(([id, label, n]) => html`<button type="button" role="tab" key=${id} aria-selected=${show === id} class=${show === id ? 'on' : ''} onClick=${() => { setQuery({ kind: id }); setLimit(40); }} data-test=${`kind-${id}`}>${label}<span class="num">${n}</span></button>`)}</div>
    <div class="toolbar mt-12"><div class="input-group search"><${Icon} name="search" /><input class="input" placeholder="Search people, companies and messages" aria-label="Search LinkedIn notifications" value=${text} onInput=${(e) => setText(e.currentTarget.value)} /></div>
      <${Button} variant="secondary" icon="chat" onClick=${() => openModal('answer-message')} data-test="answer-message">Answer a message<//></div>
    <${Card} class="tight">
      ${list.length ? html`<div class="j-notices">${list.slice(0, limit).map((n) => html`<${Notice} key=${n.id} n=${n} open=${open === n.id} onToggle=${() => setOpen(open === n.id ? null : n.id)} />`)}</div>${list.length > limit && html`<div class="center mt-12"><${Button} variant="secondary" onClick=${() => setLimit(limit + 40)}>Show more<//></div>`}`
    : html`<${Empty} icon="notifications" title=${q ? 'Nothing matches that search' : show === 'todo' ? 'Nothing needs an answer' : 'No LinkedIn notifications yet'} action=${g.id === 'off' || g.id === 'waiting' ? html`<a class="btn btn-primary" href="#/connect">Connect Gmail</a>` : null}>${show === 'todo' ? 'Recruiter messages and updates that need you show up here.' : 'They arrive from the emails LinkedIn sends you and, with the Android app, from its notifications on your phone.'}<//>`}
    <//>
    <p class="xs muted mt-12">Artha reads what LinkedIn sends you — it never logs in to LinkedIn. Something read wrong? <button type="button" class="link-btn" onClick=${() => openModal('try-email')}>See how an email is read</button></p>
  </div>`;
}

function AnswerMessage() {
  const [text, setText] = useState('');
  const [person, setPerson] = useState('');
  const about = text.trim().length > 30 ? parseJob(text) : null;
  const isJob = about && about.title && recruiterScore(text) >= 2;
  return html`<${Modal} title="Answer a message" onClose=${closeModal} footer=${html`${isJob && html`<${Button} variant="secondary" class="left" icon="add" onClick=${async () => { try { const r = await addJob({ text }, { source: 'share' }); closeModal(); toast(`${r.existed ? 'Already in' : 'Added to'} your jobs${r.view.match ? ` — ${r.view.match.score}% match` : ''}`, { tone: 'success' }); } catch (e) { toast(e.message, { tone: 'error' }); } }}>Add the job too<//>`}<${Button} variant="ghost" onClick=${closeModal}>Close<//>`}>
    <div class="col">
      <${Field} label="Their message" htmlFor="am-t"><textarea id="am-t" class="textarea" rows="5" placeholder="Paste what the recruiter wrote" value=${text} onInput=${(e) => setText(e.currentTarget.value)} data-test="message-text"></textarea><//>
      <${Field} label="Their name" htmlFor="am-p"><input id="am-p" class="input" placeholder="Optional" value=${person} onInput=${(e) => setPerson(e.currentTarget.value)} /><//>
      ${text.trim().length > 30 && html`<div><div class="label mb-8">Your answer</div><${ReplyDraft} key=${text.length > 200} message=${text} person=${person} job=${isJob ? { title: about.title, company: about.company || '' } : null} parsed=${(mainResumes()[0] || {}).parsed} link="https://www.linkedin.com/messaging/" linkLabel="Open LinkedIn messages" /></div>`}
    </div>
  <//>`;
}

function TryEmail() {
  const [subject, setSubject] = useState('');
  const [text, setText] = useState('');
  const n = subject || text ? readLinkedInEmail({ from: 'LinkedIn <notifications-noreply@linkedin.com>', subject, text }) : null;
  return html`<${Modal} title="How an email is read" onClose=${closeModal} footer=${html`${text && html`<${CopyButton} text=${JSON.stringify(n, null, 2)} class="left">Copy the result<//>`}<${Button} onClick=${closeModal}>Close<//>`}>
    <p class="small muted mb-12">Paste one of LinkedIn’s emails to see what Artha makes of it. Nothing is saved.</p>
    <div class="col">
      <${Field} label="Subject" htmlFor="te-s"><input id="te-s" class="input" value=${subject} onInput=${(e) => setSubject(e.currentTarget.value)} /><//>
      <${Field} label="Email text" htmlFor="te-t"><textarea id="te-t" class="textarea" rows="7" value=${text} onInput=${(e) => setText(e.currentTarget.value)}></textarea><//>
      ${(subject || text) && (n ? html`<div class="j-read"><div class="label">Read as</div><dl><dt>Kind</dt><dd>${(KINDS[n.kind] || KINDS.other).one}</dd>${n.person && html`<dt>From</dt><dd>${n.person}${n.role ? ` — ${n.role}` : ''}</dd>`}${n.application && html`<dt>Update</dt><dd>${appStatusText(n.application)}${n.application.title ? ` (${n.application.title})` : ''}</dd>`}${arr(n.jobs).length > 0 && html`<dt>Jobs</dt><dd>${n.jobs.map((j) => html`<div key=${j.title + j.company}>${j.title}${j.company ? ` — ${j.company}` : ''}${j.location ? `, ${j.location}` : ''}</div>`)}</dd>`}</dl></div>` : html`<${Note} icon="lock">Not kept: sign-in codes and password emails are never stored.<//>`)}
    </div>
  <//>`;
}

export const MODALS = { 'answer-message': AnswerMessage, 'try-email': TryEmail };
