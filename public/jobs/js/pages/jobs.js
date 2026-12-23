// Jobs: everything found so far, best match first — and the "Add a job" window (paste a post, a screenshot, or type it in).
import { html, useEffect, useMemo, useState } from '../../../js/lib/ui.js';
import { navigate, setQuery } from '../../../js/lib/router.js';
import { Card, Icon, Button, Empty, Field, Modal, Segmented, JobRow, METHODS, Note, facts } from '../kit.js';
import { useJ, allViews, addJob, approveAll, cleanMail, closeModal, openModal, jobsApi, aiReady, toast, whenText, mainResumes, matchResumes } from '../store.js';
import { parseJob, ASK_LABELS } from '../core/jobpost.js';
import { bestRole } from '../core/match.js';
import { roleOf, roleLabel } from '../core/roles.js';
import { linkedinJobId, linksIn, cleanUrl, norm, arr } from '../core/text.js';

const SHOW = [
  ['best', 'For you', 'Open jobs that fit'], ['ok', 'Needs your OK', 'Emails ready to go out'], ['tap', 'Apply yourself', 'LinkedIn and company forms'], ['people', 'You know someone', 'Companies where you have a contact'],
  ['saved', 'Saved', 'Kept for later'], ['applied', 'Applied', 'Already sent'], ['other', 'Not a fit', 'Listed only, with the reason'], ['skipped', 'Skipped', 'You said no'], ['all', 'Everything', ''],
];
const open = (v) => ['new', 'saved'].includes(v.row.status) && !(v.app && v.app.status !== 'failed');
const PICK = {
  best: (v) => open(v) && ['review', 'send'].includes(v.decision.action), ok: (v) => open(v) && ['review', 'send'].includes(v.decision.action) && v.job.method === 'email', tap: (v) => open(v) && ['review', 'send'].includes(v.decision.action) && v.job.method !== 'email',
  people: (v) => open(v) && v.people.length > 0, saved: (v) => v.row.status === 'saved', applied: (v) => v.row.status === 'applied' || (v.app && v.app.status !== 'failed'), other: (v) => open(v) && v.decision.action === 'list', skipped: (v) => v.row.status === 'skipped', all: () => true,
};

export default function Jobs({ query }) {
  useJ();
  const [text, setText] = useState('');
  const [sort, setSort] = useState('match');
  const [limit, setLimit] = useState(40);
  const show = PICK[query.show] ? query.show : 'best';
  useEffect(() => { if (query.add) { setQuery({ add: null }); openModal('add-job'); } }, [query.add]);
  useEffect(() => { setLimit(40); }, [show, text, query.role]);
  const views = allViews();
  const count = useMemo(() => Object.fromEntries(SHOW.map(([id]) => [id, views.filter(PICK[id]).length])), [views]);
  const roles = useMemo(() => { const m = {}; for (const v of views.filter(PICK[show])) { const r = roleOf(v.job.title); if (r) m[r] = (m[r] || 0) + 1; } return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 7); }, [views, show]);
  const q = norm(text);
  const list = views.filter(PICK[show]).filter((v) => !query.role || roleOf(v.job.title) === query.role)
    .filter((v) => !q || norm(`${v.job.title} ${v.job.company} ${v.job.location} ${arr(v.job.skills.must).join(' ')}`).includes(q))
    .sort((a, b) => (sort === 'new' ? Date.parse(b.row.found_at) - Date.parse(a.row.found_at) : (b.match ? b.match.score : 0) - (a.match ? a.match.score : 0) || Date.parse(b.row.found_at) - Date.parse(a.row.found_at)));
  const ready = show === 'ok' ? list.filter(cleanMail) : [];
  const [busy, setBusy] = useState(false);
  return html`<div class="page">
    <div class="j-tabs" role="tablist" aria-label="Which jobs">${SHOW.filter(([id]) => ['best', 'all', show].includes(id) || count[id]).map(([id, label, hint]) => html`<button key=${id} type="button" role="tab" aria-selected=${show === id} class=${show === id ? 'on' : ''} title=${hint} onClick=${() => setQuery({ show: id === 'best' ? null : id, role: null })} data-test=${`show-${id}`}>${label}<span class="num">${count[id]}</span></button>`)}</div>
    <div class="toolbar mt-12">
      <div class="input-group search"><${Icon} name="search" /><input class="input" placeholder="Search title, company or skill" aria-label="Search jobs" value=${text} onInput=${(e) => setText(e.currentTarget.value)} /></div>
      <${Segmented} label="Sort" value=${sort} onChange=${setSort} options=${[{ value: 'match', label: 'Best match' }, { value: 'new', label: 'Newest' }]} />
      ${ready.length > 0 && html`<${Button} icon="done_all" loading=${busy} onClick=${async () => { setBusy(true); await approveAll(ready); setBusy(false); }} data-test="approve-all">Approve ${ready.length === 1 ? 'it' : `all ${ready.length}`}<//>`}
      ${show === 'tap' && list.length > 0 && html`<${Button} icon="touch_app" onClick=${() => navigate('/queue')}>Go through them<//>`}
    </div>
    ${roles.length > 1 && html`<div class="j-suggest mb-12"><button type="button" class=${`chip ${!query.role ? 'sel' : ''}`} onClick=${() => setQuery({ role: null })}>All roles</button>${roles.map(([r, n]) => html`<button type="button" key=${r} class=${`chip ${query.role === r ? 'sel' : ''}`} onClick=${() => setQuery({ role: query.role === r ? null : r })}>${roleLabel(r)} · ${n}</button>`)}</div>`}
    <${Card} class="tight">
      ${list.length ? html`<div class="j-list" data-test="job-list">${list.slice(0, limit).map((v) => html`<${JobRow} key=${v.job.id} view=${v} />`)}</div>
        ${list.length > limit && html`<div class="center mt-12"><${Button} variant="secondary" onClick=${() => setLimit(limit + 40)}>Show ${Math.min(40, list.length - limit)} more<//></div>`}`
    : html`<${Empty} icon="work" title=${text ? 'Nothing matches that search' : show === 'best' ? 'No open matches yet' : 'Nothing here yet'} action=${html`<${Button} icon="add" onClick=${() => openModal('add-job')}>Add a job<//>`}>
        ${show === 'best' ? (mainResumes().length ? 'Connect Gmail so LinkedIn’s job alerts arrive by themselves, or paste any post you see.' : 'Upload a résumé first, so Artha can tell what fits you.') : 'Try another tab above.'}<//>`}
    <//>
  </div>`;
}

const LINKEDIN_HELP = 'Artha can’t open LinkedIn pages (LinkedIn doesn’t allow it). On the job, tap “… more”, copy the text under “About the job” and paste it here as well.';

/** Paste → Artha reads it and shows what it understood before anything is saved. */
function AddJob({ text: given = '', image: shot = '', source = 'manual' }) {
  const s = useJ();
  const [tab, setTab] = useState(shot ? 'image' : 'text');
  const [text, setText] = useState(given);
  const [title, setTitle] = useState('');
  const [company, setCompany] = useState('');
  const [image, setImage] = useState(shot);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState('');
  const url = cleanUrl(linksIn(text)[0] || '');
  const onlyLink = !!url && text.replace(/https?:\/\/\S+/g, '').trim().length < 30;
  const li = linkedinJobId(url);
  const job = useMemo(() => (text.trim().length > 12 && !onlyLink ? parseJob(text) : null), [text, onlyLink]);
  const several = job ? job.roles : []; // one post, several jobs: the one that suits you, unless you type another
  const pickOne = several.length ? bestRole(several, matchResumes()) : null;
  const useTitle = title || (pickOne || job || {}).title || '';
  const useCompany = company || (job && job.company) || '';

  async function readImage(data) {
    setBusy('image');
    setErrors({});
    try {
      const r = await jobsApi({ action: 'read', image: data });
      setText(r.text || '');
      if (r.title && !parseJob(r.text || '').roles.length) setTitle(r.title);
      if (r.company) setCompany(r.company);
      setTab('text');
    } catch (e) { setErrors({ image: e.message }); } finally { setBusy(''); }
  }
  useEffect(() => { if (shot && s.mode === 'cloud') readImage(shot); }, []);
  async function pick(e) {
    const f = e.currentTarget.files && e.currentTarget.files[0];
    if (!f) return;
    if (!/^image\/(?:png|jpeg|webp)$/.test(f.type)) { setErrors({ image: 'Choose a JPEG, PNG or WebP picture.' }); return; }
    if (f.size > 3 * 1024 * 1024) { setErrors({ image: 'That picture is over 3 MB — crop it to the post and try again.' }); return; }
    const data = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
    setImage(data);
    readImage(data);
  }

  async function save() {
    const next = {};
    if (!text.trim() && !useTitle) next.text = 'Paste the job post first.';
    else if (!useTitle) next.title = 'Which job is it? Type the title.';
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy('save');
    try {
      const r = await addJob({ text: onlyLink ? '' : text, title: title || (!several.length && job && job.title) || undefined, company: company || (job && job.company) || undefined, url: url || undefined, applyUrl: url && !li && !/linkedin\.com|lnkd\.in/i.test(url) ? url : undefined, linkedinId: li || undefined }, { source });
      closeModal();
      navigate(`/job?id=${r.row.id}`);
      if (r.queued) toast(`Meets all your rules — going out ${whenText(r.queued.send_after)}`, { icon: 'schedule_send', tone: 'success', duration: 7000 });
      else if (r.existed) toast(r.improved ? 'You already had this job — its details are now complete' : 'You already have this job', { icon: 'info' });
      if (r.row.apply_url && !(r.row.facts && r.row.facts.full) && s.mode === 'cloud') jobsApi({ action: 'enrich', jobId: r.row.id }).catch(() => {});
    } catch (e) { setErrors(e.field ? { [e.field]: e.message } : { text: e.message }); setBusy(''); }
  }

  const bits = job ? [
    ['Where', arr(job.cities).join(', ') || (job.mode === 'remote' ? 'Remote' : '')], ['Details', facts({ ...job, cities: [], location: '' })], ['Skills', arr(job.skills.must).slice(0, 8).join(', ')],
    ['Also listed', several.filter((r) => r !== pickOne).map((r) => r.title).join(', ')], ['How to apply', job.applyTo ? `Email ${job.applyTo}` : METHODS[job.method].how], ['Subject line', job.subject], ['They want', job.asks.map((a) => ASK_LABELS[a]).join(', ')],
  ].filter(([, v]) => v) : [];
  return html`<${Modal} title="Add a job" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="add" loading=${busy === 'save'} disabled=${busy === 'image'} onClick=${save} data-test="add-job-save">Add and check the fit<//>`}>
    <${Segmented} block value=${tab} onChange=${setTab} options=${[{ value: 'text', label: 'Paste text or a link', icon: 'content_paste' }, { value: 'image', label: 'Screenshot', icon: 'image' }]} />
    ${tab === 'image' && html`<div class="mt-12">
      <label class="drop" style="display:block"><${Icon} name="add_photo_alternate" /><div><b>${busy === 'image' ? 'Reading the picture…' : 'Choose a screenshot of the post'}</b></div><div class="small muted">Artha’s AI turns it into text you can check</div><input type="file" accept="image/png,image/jpeg,image/webp" class="hidden" onChange=${pick} data-test="add-job-image" /></label>
      ${image && html`<img src=${image} alt="The screenshot you chose" class="j-shot mt-12" />`}
      ${errors.image && html`<span class="field-error mt-8" role="alert">${errors.image}</span>`}
      ${s.mode === 'cloud' && s.status && !aiReady() && html`<p class="xs muted mt-8">Reading pictures needs the site’s AI key. Copying the text works without it.</p>`}
    </div>`}
    ${tab === 'text' && html`<div class="mt-12">
      <${Field} label="The post" htmlFor="j-paste" error=${errors.text} hint=${onlyLink ? '' : 'From LinkedIn, WhatsApp, an email or a careers page. Copy everything, including how to apply.'}>
        <textarea id="j-paste" class="textarea" rows="7" value=${text} placeholder="We’re hiring! Role: …" aria-invalid=${!!errors.text} onInput=${(e) => { setText(e.currentTarget.value); setErrors({}); }} data-test="add-job-text"></textarea>
      <//>
      ${onlyLink && html`<div class="mt-8"><${Note} tone=${li || /linkedin|lnkd/i.test(url) ? 'warn' : 'info'} icon="link">${li || /linkedin|lnkd/i.test(url) ? LINKEDIN_HELP : 'That’s a link. Add the job title below; if it’s on a careers system Artha knows (Greenhouse, Lever, Ashby, Workable…), it fetches the description itself.'}<//></div>`}
      ${(job || onlyLink || errors.title) && html`<div class="form-grid mt-12">
        <${Field} label="Job title" htmlFor="j-title" error=${errors.title}><input id="j-title" class="input" value=${useTitle} aria-invalid=${!!errors.title} placeholder="Data Engineer" onInput=${(e) => { setTitle(e.currentTarget.value); setErrors({}); }} data-test="add-job-title" /><//>
        <${Field} label="Company" htmlFor="j-company"><input id="j-company" class="input" value=${useCompany} placeholder="Not named" onInput=${(e) => setCompany(e.currentTarget.value)} /><//>
      </div>`}
      ${bits.length > 0 && html`<div class="j-read mt-12" data-test="add-job-read"><div class="label">What Artha read</div><dl>${bits.map(([k, v]) => html`<dt key=${k}>${k}</dt><dd>${v}</dd>`)}</dl></div>`}
      ${job && job.risks.filter((r) => r.high).map((r) => html`<div class="mt-8" key=${r.code}><${Note} tone="neg" icon="warning"><b>${r.text}.</b> Real employers don’t do this — be careful.<//></div>`)}
    </div>`}
  <//>`;
}

export const MODALS = { 'add-job': AddJob };
