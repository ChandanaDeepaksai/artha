// Today: what auto-apply is doing, what needs you (answers, approvals, one-tap applications, follow-ups), your best new
// matches and what your search is telling you.
import { html, useState } from '../../../js/lib/ui.js';
import { navigate } from '../../../js/lib/router.js';
import { Card, CardLink, Icon, Button, Badge, Empty, Toggle, JobRow, Note } from '../kit.js';
import {
  useJ, setupSteps, waiting, queued, sentApps, dueFollowUps, needReply, interviews, mainResumes, profileNow, rulesNow, saveRules, saveSettings, gmailState,
  approveAll, cleanMail, cancelApplication, openModal, whenText, agoText, peopleAt, allViews, tzNow,
} from '../store.js';
import { Upload } from './resumes.js';
import { countForDay, localTime } from '../core/autopilot.js';
import { funnel, takeaways } from '../core/insights.js';
import { jobFrom } from '../core/rows.js';
import { plural, listOf } from '../core/text.js';

function Setup() {
  const s = useJ();
  const steps = setupSteps();
  const left = steps.filter((x) => !x.done).length;
  if (!left || (s.settings.setup && s.settings.setup.hidden)) return null;
  return html`<${Card} title="Get set up" sub=${`${steps.length - left} of ${steps.length} done — about five minutes in all`} class="mb-16"
    action=${steps[0].done && html`<${Button} size="sm" variant="ghost" onClick=${() => saveSettings({ setup: { ...(s.settings.setup || {}), hidden: true } }).catch(() => {})}>Hide<//>`}>
    <div class="checklist">${steps.map((x) => html`<a class=${`check-item ${x.done ? 'done' : ''}`} key=${x.id} href=${`#${x.to}`} data-test=${`setup-${x.id}`}><${Icon} name=${x.done ? 'check_circle' : x.icon} /><span><b>${x.title}</b><span class="xs muted">${x.body}</span></span></a>`)}</div>
  <//>`;
}

const MODE = { off: ['Off', 'Artha lists and scores jobs. Nothing is sent.'], ask: ['Ask me first', 'Artha prepares each application and waits for your OK.'], auto: ['Automatic', 'Emails go out by themselves when a job meets all your rules.'] };

function Pilot() {
  const s = useJ();
  const r = rulesNow();
  const chosen = !!(s.settings.rules && s.settings.rules.mode);
  const [label, body] = MODE[r.mode];
  const today = localTime(Date.now(), tzNow()).date;
  const out = queued();
  const done = countForDay(s.applications.filter((a) => a.status === 'sent'), today, tzNow());
  const f = funnel(sentApps());
  const week = sentApps().filter((a) => Date.now() - Date.parse(a.sent_at || a.created_at) < 7 * 864e5).length;
  const g = gmailState();
  return html`<section class="card hero j-hero" data-test="pilot">
    <div class="row between wrap gap-16">
      <div class="grow">
        <div class="label">Auto-apply</div>
        <div class="j-hero-t">${chosen ? (r.paused ? 'Paused' : label) : 'Not chosen yet'}</div>
        <p class="j-hero-s">${!chosen ? 'Decide whether Artha may send applications by itself or should ask you first.' : r.paused ? 'Nothing goes out by itself until you switch it back on.' : body}</p>
      </div>
      <div class="row gap-8 wrap">
        ${chosen && r.mode === 'auto' && html`<button class="btn btn-glass" onClick=${() => saveRules({ paused: !r.paused }).catch(() => {})} data-test="pause"><${Icon} name=${r.paused ? 'play_arrow' : 'pause'} />${r.paused ? 'Resume' : 'Pause'}</button>`}
        <a class="btn btn-glass" href="#/autopilot"><${Icon} name="tune" />${chosen ? 'Rules' : 'Choose'}</a>
      </div>
    </div>
    ${out.length > 0 && html`<div class="j-out">${out.slice(0, 3).map((a) => html`<div class="j-out-row" key=${a.id}>
      <${Icon} name=${a.status === 'sending' ? 'outbox' : 'schedule_send'} />
      <span class="grow"><b class="truncate">${a.kind === 'follow' ? 'Follow-up: ' : ''}${a.title}${a.company ? ` · ${a.company}` : ''}</b><span class="xs">${a.status === 'sending' ? 'Sending now' : g.id === 'on' ? `Goes out ${whenText(a.send_after)}` : 'Waiting for your Gmail connection'}</span></span>
      ${a.status === 'queued' && html`<button class="btn btn-glass btn-sm" onClick=${() => openModal('outgoing', { id: a.id })}>Check</button><button class="btn btn-glass btn-sm" onClick=${() => cancelApplication(a)}>Cancel</button>`}
    </div>`)}${out.length > 3 && html`<a class="xs" href="#/applications?show=out">and ${out.length - 3} more</a>`}</div>`}
    <div class="hero-split">
      <div><div class="k">Sent by itself today</div><div class="v num">${done} <span class="xs">of ${r.perDay}</span></div></div>
      <div><div class="k">Applied in 7 days</div><div class="v num">${week}</div></div>
      <div><div class="k">Answered</div><div class="v num">${f.answered} <span class="xs">of ${f.applied}</span></div></div>
      <div><div class="k">Interviews</div><div class="v num">${f.interviews}</div></div>
    </div>
  </section>`;
}

function Need({ icon, tone, title, body, action, test }) {
  return html`<div class="list-row wrap-row j-need" data-test=${test}><span class=${`j-ic ${tone || ''}`}><${Icon} name=${icon} /></span><div class="grow"><b>${title}</b><div class="small muted">${body}</div></div>${action}</div>`;
}

function NeedsYou() {
  const s = useJ();
  const w = waiting();
  const msgs = needReply();
  const due = dueFollowUps();
  const talks = interviews();
  const failed = s.applications.filter((a) => a.status === 'failed' && Date.now() - Date.parse(a.updated_at || a.created_at) < 14 * 864e5);
  const [busy, setBusy] = useState(false);
  const ready = w.mail.filter(cleanMail);
  const names = (list) => listOf(list.slice(0, 3).map((v) => v.job.company || v.job.title), 3);
  const rows = [
    ...talks.slice(0, 2).map((a) => html`<${Need} key=${a.id} test="need-interview" icon="event" tone="gold" title=${`Interview: ${a.title}${a.company ? ` at ${a.company}` : ''}`} body=${whenText(a.interview_at)} action=${html`<${Button} size="sm" onClick=${() => openModal('application', { id: a.id })}>Prepare<//>`} />`),
    msgs.length && html`<${Need} test="need-reply" icon="chat" tone="info" title=${`${plural(msgs.length, 'message')} to look at`} body=${listOf(msgs.slice(0, 3).map((n) => n.person || n.title), 3)} action=${html`<${Button} size="sm" variant="secondary" onClick=${() => navigate('/linkedin')}>Reply<//>`} />`,
    w.mail.length && html`<${Need} test="need-ok" icon="approval" title=${`${plural(w.mail.length, 'email')} ready for your OK`} body=${names(w.mail)} action=${html`<div class="row gap-8"><${Button} size="sm" variant="secondary" onClick=${() => navigate('/jobs?show=ok')}>Check<//>${ready.length > 0 && html`<${Button} size="sm" loading=${busy} onClick=${async () => { setBusy(true); await approveAll(ready); setBusy(false); }}>${ready.length === w.mail.length ? 'Approve all' : `Approve ${ready.length}`}<//>`}</div>`} />`,
    w.tap.length && html`<${Need} test="need-tap" icon="touch_app" title=${`${plural(w.tap.length, 'job')} to apply to yourself`} body=${`${names(w.tap)} — résumé and answers are ready`} action=${html`<${Button} size="sm" variant=${w.mail.length ? 'secondary' : 'primary'} onClick=${() => navigate('/queue')}>Apply now<//>`} />`,
    due.length && html`<${Need} test="need-follow" icon="schedule_send" title=${`${plural(due.length, 'application')} to follow up`} body=${listOf(due.slice(0, 3).map((a) => a.company || a.title), 3)} action=${html`<${Button} size="sm" variant="secondary" onClick=${() => navigate('/applications?show=follow')}>Write<//>`} />`,
    ...failed.slice(0, 3).map((a) => html`<${Need} key=${a.id} test="need-failed" icon="error" tone="neg" title=${`Not sent: ${a.title}${a.company ? ` at ${a.company}` : ''}`} body=${a.error || 'Gmail refused to send it'} action=${html`<${Button} size="sm" variant="secondary" onClick=${() => openModal('application', { id: a.id })}>Fix<//>`} />`),
  ].filter(Boolean);
  return html`<${Card} title="Needs you" sub=${rows.length ? 'Most useful first' : ''}>
    ${rows.length ? html`<div class="list">${rows}</div>` : html`<${Empty} icon="check_circle" title="You’re all caught up">New matches, answers and follow-ups show up here.<//>`}
  <//>`;
}

function Best() {
  const w = waiting();
  const fresh = [...w.mail, ...w.tap].sort((a, b) => b.match.score - a.match.score).slice(0, 5);
  const total = allViews().length;
  return html`<${Card} title="Best matches" sub="From your LinkedIn alerts, shared posts and the companies you watch" action=${html`<${CardLink} href="/jobs">All ${total} jobs<//>`}>
    ${fresh.length ? html`<div class="j-list">${fresh.map((v) => html`<${JobRow} key=${v.job.id} view=${v} />`)}</div>`
    : mainResumes().length ? html`<${Empty} icon="work" title="No open matches yet" action=${html`<${Button} icon="add" onClick=${() => openModal('add-job')}>Add a job<//>`}>Jobs from LinkedIn’s emails appear here once Gmail is connected. You can also paste any post.<//>`
      : html`<${Empty} icon="description" title="Add your first résumé" action=${html`<${Button} icon="upload_file" onClick=${() => navigate('/resumes')}>Upload a résumé<//>`}>Artha needs it to tell which jobs fit you.<//>`}
  <//>`;
}

function Learnings() {
  const s = useJ();
  const tips = takeaways({ jobs: s.jobs.map(jobFrom), applications: sentApps(), resumes: mainResumes(), profile: profileNow(), people: peopleAt }).slice(0, 4);
  if (!tips.length) return null;
  return html`<${Card} title="What your search is telling you" action=${html`<${CardLink} href="/insights">Insights<//>`}>
    ${tips.map((t) => html`<div class=${`insight ${t.tone}`} key=${t.title}><span class="i-icon"><${Icon} name=${t.icon} /></span><div><div class="i-title">${t.title}</div><div class="i-body">${t.body}</div>${t.to && html`<a class="i-action" href=${`#${t.to}`}>Open<${Icon} name="chevron_right" /></a>`}</div></div>`)}
  <//>`;
}

function Sync() {
  const s = useJ();
  const g = gmailState();
  if (g.id === 'on') return html`<${Card} class="tight"><div class="row gap-8"><${Badge} tone="pos" icon="check_circle">Gmail connected<//><span class="small muted grow">Checked ${agoText(g.at)}${s.connector.saved ? ` · ${plural(s.connector.saved, 'LinkedIn email')} read` : ''}</span><a class="small" href="#/connect">Manage</a></div><//>`;
  if (g.id === 'late') return html`<${Note} tone="warn" icon="warning"><b>Gmail hasn’t checked in since ${agoText(g.at)}.</b><div class="small">New jobs and emails are waiting. Open your script in Google and run <b>connectArtha</b> again.</div><a class="btn btn-secondary btn-sm mt-8" href="#/connect">See how</a><//>`;
  return html`<${Note} tone="brand" icon="mail"><b>Connect Gmail to make it automatic</b><div class="small">Artha then reads LinkedIn’s emails every ten minutes and sends applications from your own address.</div><a class="btn btn-primary btn-sm mt-8" href="#/connect">${g.id === 'waiting' ? 'Finish connecting' : 'Connect Gmail'}</a><//>`;
}

function PilotOffer() {
  const s = useJ();
  const r = rulesNow();
  if (r.mode !== 'auto' || !r.paused) return null;
  return html`<${Card} class="tight"><div class="row between"><span class="small">Auto-apply is paused</span><${Toggle} id="j-resume" checked=${!s.settings.rules.paused} onChange=${() => saveRules({ paused: false }).catch(() => {})} label="On" /></div><//>`;
}

/** A new account: the résumés come first, everything else follows from them. */
const Start = () => html`<div class="page j-today">
  <${Setup} />
  <div class="grid">
    <div class="span-8"><${Card} title="Start with your résumés" sub="One for each kind of job you want. Artha sends the one that fits best."><${Upload} /><//></div>
    <div class="span-4"><${Sync} /></div>
  </div>
</div>`;

export default function Today() {
  const s = useJ();
  if (!s.resumes.length && !s.jobs.length && !s.applications.length) return html`<${Start} />`;
  return html`<div class="page j-today">
    <${Setup} />
    <div class="grid">
      <div class="span-8 stack"><${Pilot} /><${NeedsYou} /><${Best} /></div>
      <div class="span-4 stack"><${Sync} /><${PilotOffer} /><${Learnings} /></div>
    </div>
  </div>`;
}
