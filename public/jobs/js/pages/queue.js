// Apply now: the jobs only you can submit (LinkedIn, company forms), one at a time, with everything ready to paste.
import { html, useState } from '../../../js/lib/ui.js';
import { navigate } from '../../../js/lib/router.js';
import { Card, Icon, Button, Empty, Score, facts, Badge } from '../kit.js';
import { useJ, waiting, setJobStatus, agoText } from '../store.js';
import { ApplyKit } from './job.js';
import { listOf } from '../core/text.js';

export default function Queue() {
  useJ();
  const list = waiting().tap;
  const [later, setLater] = useState({});
  const [done, setDone] = useState(0);
  const rest = list.filter((v) => !later[v.job.id]);
  const v = rest[0];
  if (!v) {
    return html`<div class="page"><${Card}><${Empty} icon=${done ? 'celebration' : 'touch_app'} title=${done ? `Done — ${done} applied` : Object.keys(later).length ? 'That’s all for now' : 'Nothing to apply to yourself right now'}
      action=${html`<div class="row wrap gap-8" style="justify-content:center"><${Button} onClick=${() => navigate('/jobs')}>All jobs<//>${Object.keys(later).length > 0 && html`<${Button} variant="secondary" onClick=${() => setLater({})}>Go through the skipped ones<//>`}</div>`}>
      ${done ? 'Artha follows each one and tells you when it’s time to nudge.' : 'Good matches on LinkedIn and company sites line up here.'}<//><//></div>`;
  }
  const { job, match } = v;
  return html`<div class="page j-queue">
    <div class="row between mb-12"><span class="small muted">${rest.length} left${done ? ` · ${done} done` : ''}</span><a class="small" href=${`#/job?id=${job.id}`}>Open the full page</a></div>
    <${Card}>
      <div class="j-head mb-16" data-test="queue-job"><${Score} match=${match} size=${58} /><div class="grow"><h2 class="j-title">${job.title}</h2><div class="j-sub"><b>${job.company || 'Company not named'}</b>${facts(job) && html`<span class="muted"> · ${facts(job)}</span>`}</div>
        <div class="j-tags"><${Badge}>${agoText(job.foundAt)}<//>${match.have.length > 0 && !match.guessed && html`<span class="small muted">You have ${listOf(match.have, 4)}</span>`}${v.people.length > 0 && html`<${Badge} tone="gold" icon="group">You know ${v.people[0].name}<//>`}</div></div></div>
      ${match.guessed && html`<div class="callout warn mb-12"><${Icon} name="visibility" /><div>Only the title is known. Read the description on the page before you apply.</div></div>`}
      <${ApplyKit} key=${job.id} view=${v} bare onDone=${() => setDone((n) => n + 1)} onSkip=${() => setLater({ ...later, [job.id]: true })} />
      <div class="divider"></div>
      <button type="button" class="link-btn small muted" onClick=${() => setJobStatus(v.row, 'skipped')}>Not interested — don’t show it again</button>
    <//>
  </div>`;
}
