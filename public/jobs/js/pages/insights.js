// Insights: how applications move along, what gets answers, and the skills your jobs ask for that your résumés don't show.
import { html } from '../../../js/lib/ui.js';
import { Card, Icon, Button, Empty, Bars, Badge, Note } from '../kit.js';
import { useJ, sentApps, mainResumes, profileNow, saveProfile, peopleAt, tzNow, openModal, toast } from '../store.js';
import { funnel, byResume, byRole, byMethod, perDay, takeaways, uncoveredRoles } from '../core/insights.js';
import { skillGaps } from '../core/match.js';
import { jobFrom } from '../core/rows.js';
import { arr, plural, uniq } from '../core/text.js';

const pct = (x) => `${Math.round(x * 100)}%`;

function Compare({ title, sub, rows }) {
  if (!rows.length) return null;
  return html`<${Card} title=${title} sub=${sub}><${Bars} rows=${rows.map((r) => ({ label: r.label, value: r.answerRate, text: `${r.answered}/${r.applied}`, tone: r.answerRate >= 0.3 ? 'pos' : r.answerRate >= 0.1 ? 'warn' : 'neg' }))} />${rows.some((r) => r.applied < 5) && html`<p class="xs muted mt-12">Few applications in some rows — a hint, not a verdict yet.</p>`}<//>`;
}

export default function Insights() {
  const s = useJ();
  const apps = sentApps();
  const f = funnel(apps);
  const jobs = s.jobs.map(jobFrom);
  const resumes = mainResumes();
  const profile = profileNow();
  const tips = takeaways({ jobs, applications: apps, resumes, profile, people: peopleAt });
  const gaps = skillGaps(jobs, resumes, profile).slice(0, 10);
  const roles = uncoveredRoles(jobs, resumes);
  const days = perDay(apps, { tz: tzNow() });
  const top = Math.max(1, ...days.map((d) => d.n));
  const wanted = {};
  for (const j of jobs) if (arr(j.skills.must).length >= 3) for (const k of uniq(j.skills.must)) wanted[k] = (wanted[k] || 0) + 1;
  const mine = new Set(resumes.flatMap((r) => arr(r.parsed.skills).map((k) => k.label)));
  const demand = Object.entries(wanted).sort((a, b) => b[1] - a[1]).slice(0, 14);
  if (!apps.length && !jobs.length) return html`<div class="page"><${Card}><${Empty} icon="insights" title="Nothing to learn from yet" action=${html`<${Button} icon="add" onClick=${() => openModal('add-job')}>Add a job<//>`}>After a few jobs and applications, this page shows what works for you.<//><//></div>`;
  const step = (label, n, of, icon) => html`<div class="j-fun"><span class="j-ic"><${Icon} name=${icon} /></span><b class="num">${n}</b><span>${label}</span>${of > 0 && html`<span class="xs muted">${pct(n / of)}</span>`}</div>`;
  return html`<div class="page"><div class="grid">
    <div class="span-8 stack">
      <${Card} title="From application to offer" sub="A “no” counts as an answer"><div class="j-funnel">${step('Applied', f.applied, 0, 'send')}${step('Answered', f.answered, f.applied, 'forum')}${step('Interviews', f.interviews, f.applied, 'event')}${step('Offers', f.offers, f.applied, 'celebration')}</div>
        <div class="mt-20"><div class="label mb-8">Applications per day, last 4 weeks</div><div class="j-days-chart" role="img" aria-label=${`${plural(days.reduce((a, d) => a + d.n, 0), 'application')} in four weeks`}>${days.map((d) => html`<span key=${d.date} title=${`${d.date}: ${d.n}`}><i class=${d.n ? '' : 'zero'} style=${`height:${d.n ? Math.max(10, (d.n / top) * 100) : 4}%`}></i></span>`)}</div></div><//>
      <${Compare} title="Which résumé gets answers" sub="Answered out of sent" rows=${byResume(apps, s.resumes)} />
      <div class="grid"><div class="span-6"><${Compare} title="By kind of role" rows=${byRole(apps).slice(0, 6)} /></div><div class="span-6"><${Compare} title="By how you applied" rows=${byMethod(apps)} /></div></div>
      <${Card} title="Skills your jobs ask for" sub="Green: in your résumés"><div class="j-tags">${demand.length ? demand.map(([k, n]) => html`<span class=${`badge ${mine.has(k) ? 'pos' : 'j-line'}`} key=${k}>${k} · ${n}</span>`) : html`<span class="small muted">Shows up once a few jobs have full descriptions.</span>`}</div><//>
    </div>
    <div class="span-4 stack">
      ${tips.length > 0 && html`<${Card} title="What to do with it">${tips.map((t) => html`<div class=${`insight ${t.tone}`} key=${t.title}><span class="i-icon"><${Icon} name=${t.icon} /></span><div><div class="i-title">${t.title}</div><div class="i-body">${t.body}</div></div></div>`)}<//>`}
      <${Card} title="Worth learning next" sub="Asked for often, not in any résumé">${gaps.length ? html`<div class="list">${gaps.map((g) => html`<div class="list-row" key=${g.skill}><div class="grow"><b>${g.skill}</b><div class="xs muted">${plural(g.jobs, 'job')}${g.near ? ` · you know ${g.near}` : ''}</div></div><${Button} size="sm" variant="ghost" onClick=${async () => { await saveProfile({ skills: uniq([...arr(profile.skills), g.skill]) }).catch(() => {}); toast(`${g.skill} counts from now on — add it to your résumé too`, { tone: 'success' }); }}>I know it<//></div>`)}</div>` : html`<p class="small muted">Nothing stands out. Your résumés cover what these jobs ask for.</p>`}<//>
      ${roles.length > 0 && html`<${Card} title="Roles without a résumé"><div class="j-tags">${roles.map((r) => html`<${Badge} key=${r.role}>${r.label} · ${r.jobs}<//>`)}</div><a class="btn btn-secondary btn-sm mt-12" href="#/resumes">Add one</a><//>`}
      <${Note} icon="lock">Counted on your device from your own data. Nothing is compared with other people.<//>
    </div>
  </div></div>`;
}
