// One job: how well you fit and why, the résumé to send, the email or the apply kit, changes that would make the résumé
// stronger for it, people you know there, and interview questions based on your own résumé.
import { html, useEffect, useMemo, useState, Fragment } from '../../../js/lib/ui.js';
import { navigate } from '../../../js/lib/router.js';
import {
  Card, Icon, Button, Badge, Empty, Field, Modal, Score, JobRow, METHODS, SOURCES, facts, Diff, CopyRow, CopyButton, Note, Bars, Paper, AppBadge,
} from '../kit.js';
import {
  useJ, viewOf, jobById, loadDescription, setJobStatus, updateJob, pickResume, completeJob, removeJob, queueEmail, markApplied, canSend, nextSend, whenText, agoText, mainResumes, profileNow, rulesNow,
  resumeFile, addResume, replaceResume, removeResume, saveProfile, openModal, closeModal, confirmJ, toast, jobsApi, aiReady, allViews,
} from '../store.js';
import { saveFile, buildTailored, isDocx } from '../files.js';
import { answersFor, applicationEmail, connectNote, referralMessage, resumeFileName } from '../core/letters.js';
import { suggestEdits, guardEdit } from '../core/tailor.js';
import { yearsText } from '../core/match.js';
import { ASK_LABELS } from '../core/jobpost.js';
import { arr, cut, listOf, plural, uniq, emailsIn, linksIn, cleanUrl, isFreeMail } from '../core/text.js';
import { helperOn, handToHelper } from '../helper.js';
import { AnswerInputs, saveAnswers } from './profile.js';
import { ApplicationDetail } from './applications.js';
import { Prep } from './prep.js';

/** Downloads the résumé chosen for a job, named the way an employer expects. */
export async function downloadFor(view) {
  try {
    const f = await resumeFile(view.resume);
    const name = resumeFileName(profileNow(), view.resume.parsed, { label: view.resume.label.split(' — ')[0] }, isDocx(view.resume) ? 'docx' : 'pdf');
    if (saveFile(name, f.bytes, f.mime)) toast(`Saved ${name}`, { icon: 'download_done', tone: 'success' });
    else toast('Couldn’t save it here — open Artha in your phone’s browser to download it', { tone: 'error' });
  } catch (e) { toast(e.message, { tone: 'error' }); }
}
const applyLink = (view) => view.job.applyUrl || view.job.url || linksIn(view.job.description)[0] || '';

// ------------------------------------------------------------------ applying by email
function EmailApply({ view }) {
  const s = useJ();
  const { job, row, letter, resume } = view;
  const [edit, setEdit] = useState(null); // null: follow the draft; else your own version
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [answers, setAnswers] = useState({});
  const to = edit ? edit.to : letter.to;
  const subject = edit ? edit.subject : letter.subject;
  const body = edit ? edit.body : letter.body;
  const set = (patch) => { setErr(''); setEdit({ to, subject, body, ...patch }); };
  const ready = canSend();
  const missing = letter.missing.filter((m) => !(edit && edit.body.includes(`${m.label}:`)));

  async function send(now) {
    if (!/^[a-z0-9._%+-]+@([a-z0-9-]+\.)+[a-z]{2,24}$/i.test(to.trim())) { setErr('That email address doesn’t look right.'); return; }
    if (body.trim().length < 40) { setErr('The email is almost empty.'); return; }
    if (missing.length && !(await confirmJ({ title: 'Send without all the details?', body: `The post asks for ${missing.map((m) => m.label.toLowerCase()).join(', ')}. Emails that skip this are often ignored.`, confirmLabel: 'Send anyway' }))) return;
    setBusy(now ? 'now' : 'later');
    try { await queueEmail(view, { to, subject, body, now }); } catch { setBusy(''); }
  }
  async function polish() {
    setBusy('ai');
    setErr('');
    try { const r = await jobsApi({ action: 'letter', draft: body, job: { title: job.title, company: job.company, text: cut(row.description || '', 5000) } }); set({ body: r.body }); toast('Polished — check it before it goes out', { icon: 'auto_awesome', tone: 'success' }); } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  const gmail = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return html`<${Card} title="Apply by email" sub=${`With your ${resume.label} résumé attached`} action=${html`<${Badge} tone="brand" icon="mail">${job.applyTo}<//>`} id="apply">
    ${missing.length > 0 && html`<div class="mb-12"><${Note} tone="warn" icon="edit_note"><b>The post asks for ${missing.map((m) => m.label.toLowerCase()).join(', ')}.</b><div class="small">Fill it in once — Artha uses it for every later post too.</div>
      <div class="form-grid mt-8"><${AnswerInputs} ids=${missing.map((m) => m.id)} value=${answers} onChange=${setAnswers} /></div>
      <${Button} size="sm" class="mt-8" icon="save" loading=${busy === 'answers'} disabled=${!Object.values(answers).some((x) => String(x).trim())} onClick=${async () => { setBusy('answers'); try { await saveAnswers(answers); setAnswers({}); setEdit(null); toast('Saved and added to the email', { tone: 'success' }); } catch { /* a toast says why */ } setBusy(''); }}>Add to the email<//><//></div>`}
    ${isFreeMail(to) && html`<div class="mb-12"><${Note} tone="warn" icon="person"><b>This is a personal address, not a company one.</b><div class="small">Many recruiters use one, but so do scams. Never pay or send ID documents.</div><//></div>`}
    <div class="j-mail">
      <${Field} label="To" htmlFor="j-to"><input id="j-to" class="input" type="email" value=${to} onInput=${(e) => set({ to: e.currentTarget.value })} /><//>
      <${Field} label="Subject" htmlFor="j-sub" hint=${job.subject ? 'Written the way the post asks for it' : ''}><input id="j-sub" class="input" value=${subject} onInput=${(e) => set({ subject: e.currentTarget.value })} data-test="mail-subject" /><//>
      <${Field} label="Message" htmlFor="j-body"><textarea id="j-body" class="textarea" rows="13" value=${body} onInput=${(e) => set({ body: e.currentTarget.value })} data-test="mail-body"></textarea><//>
    </div>
    <p class="xs muted mt-8">Written only from facts in your résumé and profile. ${edit ? html`<button type="button" class="link-btn" onClick=${() => setEdit(null)}>Undo my changes</button>` : ''}</p>
    ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}
    <div class="row wrap gap-8 mt-12">
      ${ready
    ? html`<${Button} icon="schedule_send" loading=${busy === 'later'} onClick=${() => send(false)} data-test="mail-send">Send ${whenText(nextSend())}<//><${Button} variant="secondary" icon="send" loading=${busy === 'now'} onClick=${() => send(true)} data-test="mail-now">Send now<//>`
    : html`<a class="btn btn-primary" href=${gmail} target="_blank" rel="noopener noreferrer"><${Icon} name="open_in_new" />Open in Gmail</a><${Button} variant="secondary" icon="download" onClick=${() => downloadFor(view)}>Résumé to attach<//><${Button} variant="secondary" icon="check" onClick=${() => markApplied(view, { method: 'email' })}>I sent it<//>`}
      ${aiReady() && html`<${Button} variant="ghost" icon="auto_awesome" loading=${busy === 'ai'} onClick=${polish}>Polish<//>`}
      <${CopyButton} text=${`${subject}\n\n${body}`} variant="ghost">Copy<//>
    </div>
    ${!ready && s.mode === 'cloud' && html`<p class="xs muted mt-8"><a href="#/connect">Connect Gmail</a> and Artha sends it for you, with the résumé attached.</p>`}
  <//>`;
}

// ------------------------------------------------------------------ applying yourself, with everything ready
/** Résumé, answers and link for a job that needs you: LinkedIn Easy Apply, a company form or a direct message. */
export function ApplyKit({ view, onDone, onSkip, bare = false }) {
  const { job, resume, match } = view;
  const profile = profileNow();
  const a = answersFor(profile, resume && resume.parsed, job);
  const link = applyLink(view);
  const [opened, setOpened] = useState(false);
  const [more, setMore] = useState(false);
  const letter = useMemo(() => applicationEmail({ job, resume, profile, match }), [view]);
  const asks = uniq([...job.asks, 'total_exp', 'notice', 'ctc', 'ectc', 'location', 'phone']);
  const rows = [...asks, ...(more ? ['relevant_exp', 'pref_location', 'linkedin', 'github', 'portfolio', 'reason', 'offers'] : [])].filter((id, i, l) => l.indexOf(id) === i);
  const part = job.source === 'search' && job.method === 'unknown'; // Google shows only the start of a post
  const how = part ? 'Google shows only the start of this post. Open it to see how to apply. If it gives an email address, copy the whole text and paste it here: Artha can then send it.' : job.method === 'linkedin' ? 'LinkedIn doesn’t let apps press Easy Apply, so this last step is yours — about 20 seconds with everything ready.' : job.method === 'dm' ? 'The post asks for a direct message. Copy this one, then open the post.' : job.method === 'unknown' ? 'The post doesn’t say how to apply.' : helperOn() ? 'Open the form, then click the Artha icon in your browser: it types these in and attaches the résumé. You check it and submit.' : 'Fill in the form with your résumé and these answers. The form filler (in Connections) can type them for you.';
  const dm = `Hi${job.person ? ` ${job.person.split(' ')[0]}` : ''}, I saw your post about the ${job.title} role${job.company ? ` at ${job.company}` : ''}. ${match && match.have.length ? `I work with ${match.have.slice(0, 3).join(', ')}` : 'It looks like a good fit'}${a.total_exp && a.total_exp !== 'Fresher' ? ` and have ${a.total_exp} of experience` : ''}. May I send you my résumé?`;
  const body = html`<${Fragment}>
    <p class="small muted">${how}</p>
    ${job.method === 'unknown' && !link && html`<${HowToApply} view=${view} />`}
    <div class="j-kit mt-12">
      <div class="j-kit-file"><${Icon} name="description" /><div class="grow"><b class="truncate">${resume.label}</b><span class="xs muted">${match ? `${match.score}% match — best of your ${plural(mainResumes().length, 'résumé')}` : ''}</span></div><${Button} size="sm" variant="secondary" icon="download" onClick=${() => downloadFor(view)}>Download<//></div>
      ${job.method === 'dm' ? html`<${CopyRow} label="Message" value=${dm} wide />` : html`<div class="j-answers">${rows.map((id) => html`<${CopyRow} key=${id} label=${ASK_LABELS[id]} value=${a[id]} />`)}</div>
        <div class="row wrap gap-8"><${CopyButton} text=${letter.body} variant="ghost">Copy a cover note<//>${job.method === 'linkedin' && html`<${CopyButton} text=${connectNote({ person: job.person, job, profile })} variant="ghost">Copy a note for the recruiter<//>`}${!more && html`<button type="button" class="link-btn small" onClick=${() => setMore(true)}>More answers</button>`}</div>
        ${rows.some((id) => !a[id]) && html`<p class="xs muted">Not saved yet: ${rows.filter((id) => !a[id]).map((id) => ASK_LABELS[id].toLowerCase()).join(', ')} — <a href="#/profile">add them once</a>.</p>`}`}
    </div>
    <div class="row wrap gap-8 mt-16">
      ${link && html`<a class=${`btn ${opened ? 'btn-secondary' : 'btn-primary'}`} href=${link} target="_blank" rel="noopener noreferrer" onClick=${() => { setOpened(true); if (['site', 'form'].includes(job.method)) handToHelper(view); }} data-test="kit-open"><${Icon} name="open_in_new" />${job.method === 'linkedin' ? 'Open on LinkedIn' : job.method === 'dm' || /linkedin\.com\/(?:posts|feed)\//i.test(link) ? 'Open the post' : 'Open the form'}</a>`}
      ${part && html`<${Button} variant="secondary" icon="content_paste" onClick=${() => openModal('paste-desc', { id: view.row.id })}>Paste the full post<//>`}
      <${Button} variant=${opened || !link ? 'primary' : 'secondary'} icon="check" onClick=${async () => { await markApplied(view).catch(() => {}); if (onDone) onDone(); }} data-test="kit-done">I applied<//>
      ${onSkip && html`<${Button} variant="ghost" onClick=${onSkip}>Skip<//>`}
    </div>
  <//>`;
  return bare ? body : html`<${Card} title=${{ linkedin: 'Apply on LinkedIn', dm: 'Apply with a LinkedIn message', unknown: 'How to apply' }[job.method] || 'Apply on the company’s site'} id="apply">${body}<//>`;
}

function HowToApply({ view }) {
  const [v, setV] = useState('');
  const [err, setErr] = useState('');
  async function save() {
    const mail = emailsIn(v)[0];
    const link = cleanUrl(linksIn(v)[0] || '');
    if (!mail && !link) { setErr('Paste an email address or a link that starts with https://'); return; }
    await updateJob(view.row, mail ? { method: 'email', apply_to: mail } : { method: /linkedin\.com|lnkd\.in/.test(link) ? 'linkedin' : 'site', apply_url: link }).catch(() => {});
  }
  return html`<div class="mt-8"><${Field} label="Know how? Paste the email address or link" htmlFor="j-how" error=${err}><div class="row gap-8"><input id="j-how" class="input" value=${v} placeholder="careers@company.com or https://…" onInput=${(e) => { setV(e.currentTarget.value); setErr(''); }} /><${Button} variant="secondary" onClick=${save}>Save<//></div><//></div>`;
}

// ------------------------------------------------------------------ why it fits
function Fit({ view }) {
  const { match, job } = view;
  if (!match) return null;
  const chips = (list, tone, icon) => list.map((x) => html`<${Badge} key=${x} tone=${tone} icon=${icon}>${x}<//>`);
  return html`<${Card} title="Why this score" sub=${match.why}>
    <${Bars} rows=${[{ label: 'Skills', value: match.parts.skills / 100, text: `${match.parts.skills}%` }, { label: 'Kind of role', value: match.parts.role / 100, text: `${match.parts.role}%` }, { label: 'Experience', value: match.parts.years / 100, text: match.years ? yearsText(match.years) : 'not said' }, { label: 'Location', value: match.parts.place / 100, text: cut(match.placeNote || 'not said', 18) }].map((r) => ({ ...r, tone: r.value >= 0.75 ? 'pos' : r.value >= 0.45 ? 'warn' : 'neg' }))} />
    ${match.guessed && html`<p class="xs muted mt-12">Only the title is known, so this compares you with what a ${job.title} usually needs. Paste the description for a real answer.</p>`}
    ${match.have.length > 0 && html`<div class="mt-12"><div class="label">You have</div><div class="j-tags">${chips(match.have, 'pos', 'check')}</div></div>`}
    ${match.close.length > 0 && html`<div class="mt-12"><div class="label">Close</div><div class="j-tags">${match.close.map((c) => html`<${Badge} key=${c.want} tone="warn">${c.want}${c.have ? ` — you know ${c.have}` : ''}<//>`)}</div></div>`}
    ${match.missing.length + match.niceMissing.length > 0 && html`<div class="mt-12"><div class="label">Not in this résumé</div><div class="j-tags">${chips(match.missing, 'neg')}${match.niceMissing.map((x) => html`<${Badge} key=${x}>${x} (nice to have)<//>`)}</div></div>`}
    ${match.blockers.length > 0 && html`<div class="mt-12"><div class="label">Watch out</div><ul class="j-ul">${match.blockers.map((b) => html`<li key=${b.code}>${b.text}</li>`)}</ul></div>`}
  <//>`;
}

function PickResume({ view }) {
  const s = useJ();
  const { options, resume, row } = view;
  if (options.length < 2) return null;
  return html`<${Card} title="Résumé for this job" sub="The best fit is chosen for you">
    <div class="j-pick">${options.slice(0, 7).map((m, i) => { const r = s.resumes.find((x) => x.id === m.resumeId); return r && html`<button type="button" key=${r.id} class=${resume && resume.id === r.id ? 'on' : ''} onClick=${() => pickResume(row, r.id).catch(() => {})}><${Icon} name=${resume && resume.id === r.id ? 'radio_button_checked' : 'radio_button_unchecked'} /><span class="grow truncate">${r.label}</span>${r.for_job ? html`<${Badge} tone="gold">Tailored<//>` : i === 0 && html`<${Badge} tone="pos">Best<//>`}<b class="num">${m.score}%</b></button>`; })}</div>
  <//>`;
}

// ------------------------------------------------------------------ tailoring
function Tailor({ view, description }) {
  const s = useJ();
  const { job, row } = view;
  const made = s.resumes.find((r) => r.for_job === row.id);
  const base = (view.resume && view.resume.for_job ? s.resumes.find((r) => r.id === view.resume.parent_id) : view.resume) || mainResumes()[0];
  const match = view.options.find((m) => base && m.resumeId === base.id) || view.match;
  const [known] = useState(() => arr(profileNow().skills)); // as you opened the page, so a skill you confirm stays where it is
  const changes = arr(made && made.file_info && made.file_info.changes); // what this job's version already has
  const [yes, setYes] = useState(() => Object.fromEntries(changes.map((e) => [e.id, true])));
  const [no, setNo] = useState({});
  const [ai, setAi] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [peek, setPeek] = useState(false);
  const base0 = base && base.id;
  const rules = useMemo(() => (base && match ? suggestEdits({ resume: base, job, match, resumes: mainResumes(), profile: { ...profileNow(), skills: known }, jobText: description }) : []), [base0, row.id, description]);
  if (!base) return null;
  const took = new Set(changes.map((e) => e.confirm).filter((x) => typeof x === 'string'));
  const all = [...rules.filter((e) => !(e.adds && e.adds.every((x) => took.has(x)))), ...arr(ai && ai.edits), ...changes].filter((e, i, l) => !no[e.id] && l.findIndex((x) => x.id === e.id) === i);
  const chosen = all.filter((e) => yes[e.id]);
  const thin = !job.full && job.skills.must.length < 3;

  async function askAi() {
    setBusy('ai');
    setErr('');
    try {
      const r = await jobsApi({ action: 'tailor', bullets: base.parsed.bullets.map((b) => b.text), resumeText: base.parsed.text, known: arr(profileNow().skills), job: { title: job.title, must: job.skills.must, text: cut(description || '', 6000) } });
      const edits = arr(r.edits).filter((e) => guardEdit(e, { resumeText: base.parsed.text, known: arr(profileNow().skills), jobTitle: job.title }).ok).map((e) => ({ id: `ai:${e.before}|${e.after}`, kind: 'rewrite', title: arr(e.confirm).length ? `Rewrite — only if you’ve used ${e.confirm.join(', ')}` : 'Sharper wording', why: e.why, before: e.before, after: e.after }));
      setAi({ edits });
      if (!edits.length) toast('The AI had nothing better that was also true', { icon: 'info' });
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  async function make() {
    setBusy('make');
    setErr('');
    try {
      const f = await resumeFile(base);
      const r = buildTailored({ resume: base, bytes: f.bytes, edits: chosen, profile: {} });
      if (!r.applied) throw new Error('Those changes couldn’t be placed in this résumé — edit it yourself and upload it.');
      const name = `${base.label} — ${job.company || job.title}`;
      const file = { parsed: r.parsed, bytes: r.bytes, name: `${name}.${r.format}`, mime: r.mime, info: { ...r.info, changes: chosen } };
      if (made) await replaceResume(made, file);
      const saved = made || await addResume(file, { label: name, parentId: base.id, forJob: row.id });
      await pickResume(row, saved.id);
      const what = r.format === 'docx' ? 'Your Word file was updated with your changes' : isDocx(base) ? 'These changes don’t fit your Word file’s layout, so Artha made a clean PDF with them' : 'Made a clean one-column PDF with your changes';
      toast(r.missed ? `${what}, except ${plural(r.missed, 'line')} it couldn’t place` : what, { icon: 'task_alt', tone: 'success', duration: 7000 });
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  const accept = async (e) => { setYes({ ...yes, [e.id]: !yes[e.id] }); if (e.kind === 'skill' && !yes[e.id]) await saveProfile({ skills: uniq([...arr(profileNow().skills), e.confirm]) }).catch(() => {}); };
  const same = made && chosen.length === changes.length && chosen.every((e) => changes.some((x) => x.id === e.id)); // nothing new to put in
  return html`<${Card} title="Make your résumé stronger for this job" sub=${`Starting from “${base.label}”. Only true things — nothing is added without your yes.`} id="tailor"
    action=${aiReady() && !ai && !thin && html`<${Button} size="sm" variant="secondary" icon="auto_awesome" loading=${busy === 'ai'} onClick=${askAi}>More ideas<//>`}>
    ${made && html`<div class="j-made"><${Icon} name="task_alt" /><div class="grow"><b>${made.label}</b><div class="xs muted">${view.resume && view.resume.id === made.id ? 'This version goes out with this application' : 'Made, but not chosen'} · ${(view.options.find((m) => m.resumeId === made.id) || {}).score}% match</div></div>
      <${Button} size="sm" variant="ghost" icon="visibility" onClick=${() => setPeek(!peek)}>${peek ? 'Hide' : 'Preview'}<//><${Button} size="sm" variant="ghost" icon="download" onClick=${() => downloadFor({ ...view, resume: made })}>Download<//><button class="icon-btn sm" aria-label="Delete this version" title="Delete this version" onClick=${() => removeResume(made)}><${Icon} name="delete" /></button></div>
      ${peek && html`<${Paper} parsed=${made.parsed} />`}`}
    ${thin && !made ? html`<${Note} icon="info">Paste the job’s description first — with only a title there’s nothing specific to tailor for.<//>`
    : all.length ? html`<div class="j-edits" data-test="edits">${all.map((e) => html`<div class=${`j-edit ${yes[e.id] ? 'on' : ''}`} key=${e.id} data-test=${`edit-${e.kind}`}>
        <div class="row between start gap-8"><div class="grow"><b>${e.title}</b><div class="small muted">${e.why}</div></div>
          <div class="row gap-6">${e.kind === 'skill' ? html`<${Button} size="sm" variant=${yes[e.id] ? 'primary' : 'secondary'} icon=${yes[e.id] ? 'check' : undefined} onClick=${() => accept(e)}>Yes, I have<//><${Button} size="sm" variant="ghost" onClick=${() => setNo({ ...no, [e.id]: true })}>No<//>` : html`<${Button} size="sm" variant=${yes[e.id] ? 'primary' : 'secondary'} icon=${yes[e.id] ? 'check' : undefined} onClick=${() => accept(e)}>${yes[e.id] ? 'Added' : 'Use this'}<//>`}</div></div>
        ${e.move ? html`<p class="j-diff">Move to the top: <ins>${e.move}</ins></p>` : html`<${Diff} before=${e.before} after=${e.after || e.text} />`}
      </div>`)}</div>
      <div class="row wrap gap-8 mt-12"><${Button} icon="description" disabled=${!chosen.length || same} loading=${busy === 'make'} onClick=${make} data-test="make-version">${made ? 'Update' : 'Make'} my version${chosen.length ? ` with ${plural(chosen.length, 'change')}` : ''}<//>${all.some((e) => e.kind !== 'skill' && !yes[e.id]) && html`<${Button} variant="ghost" onClick=${() => setYes({ ...yes, ...Object.fromEntries(all.filter((e) => e.kind !== 'skill' && !/^Rewrite —/.test(e.title)).map((e) => [e.id, true])) })}>Use all<//>`}</div>
      <p class="xs muted mt-8">${isDocx(base) ? 'Your Word file keeps its design; only these lines change.' : 'PDFs can’t be edited, so Artha writes a clean one-column PDF with the same content. Upload a Word file to keep your own design.'}</p>`
      : !made && html`<p class="small muted">Nothing to change — this résumé already shows what the post asks for.</p>`}
    ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}
  <//>`;
}

// ------------------------------------------------------------------ description, people, preparation
function Description({ view, description }) {
  const s = useJ();
  const { job, row } = view;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function find() {
    setBusy(true);
    setErr('');
    try { const r = await jobsApi({ action: 'enrich', jobId: row.id }); if (!r.found) setErr(`${job.company || 'The company'} doesn’t publish it anywhere Artha can read. Copy it from LinkedIn instead.`); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  const long = (description || '').length > 900;
  return html`<${Card} title="The post" action=${job.url && html`<a class="card-link" href=${job.url} target="_blank" rel="noopener noreferrer">Open original<${Icon} name="open_in_new" /></a>`}>
    ${description === undefined ? html`<div class="skeleton" style="height:90px"></div>`
    : description ? html`<div class=${`j-desc ${long && !open ? 'cut' : ''}`}>${description}</div>${long && html`<button type="button" class="link-btn small mt-8" onClick=${() => setOpen(!open)}>${open ? 'Show less' : 'Read all of it'}</button>`}`
      : html`<${Note} icon="info"><b>Only the title is known so far.</b><div class="small">LinkedIn’s emails don’t include descriptions, and Artha can’t open LinkedIn pages.</div>
        <div class="row wrap gap-8 mt-8">${s.mode === 'cloud' && job.company && html`<${Button} size="sm" icon="travel_explore" loading=${busy} onClick=${find}>Look on ${cut(job.company, 24)}’s site<//>`}<${Button} size="sm" variant="secondary" icon="content_paste" onClick=${() => openModal('paste-desc', { id: row.id })} data-test="paste-desc">Paste the description<//></div>
        ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}<//>`}
  <//>`;
}

function PasteDescription({ id }) {
  const row = jobById(id);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!row) return null;
  async function save() {
    if (text.trim().length < 120 && !emailsIn(text).length) { setErr('That’s very short. On LinkedIn, tap “… more” first, then copy the whole “About the job” part.'); return; }
    setBusy(true);
    try { const r = await completeJob(row, text); closeModal(); toast(r.queued ? `Meets all your rules — going out ${whenText(r.queued.send_after)}` : `Now a ${r.view.match ? `${r.view.match.score}% match` : 'complete job'}`, { icon: 'check_circle', tone: 'success' }); } catch { setBusy(false); }
  }
  return html`<${Modal} title="Paste the description" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} loading=${busy} onClick=${save} data-test="desc-save">Save and score again<//>`}>
    <p class="small muted mb-12">${row.title}${row.company ? ` at ${row.company}` : ''}. ${row.url && html`<a href=${row.url} target="_blank" rel="noopener noreferrer">Open it</a>, copy the text under “About the job”, and paste it here.`}</p>
    <${Field} label="Description" htmlFor="j-desc-in" error=${err}><textarea id="j-desc-in" class="textarea" rows="10" value=${text} aria-invalid=${!!err} onInput=${(e) => { setText(e.currentTarget.value); setErr(''); }} data-test="desc-text"></textarea><//>
  <//>`;
}

function People({ view }) {
  const { people, job } = view;
  if (!people.length) return null;
  return html`<${Card} title=${`People you know at ${job.company}`} sub="A referral usually gets read first">
    <div class="list">${people.slice(0, 5).map((c) => html`<div class="list-row" key=${c.id}><span class="j-ic gold"><${Icon} name="person" /></span><div class="grow"><b class="truncate">${c.name}</b><div class="xs muted truncate">${c.position}</div></div><${Button} size="sm" variant="secondary" onClick=${() => openModal('referral', { contact: c, jobId: job.id })}>Ask<//></div>`)}</div>
  <//>`;
}
function Referral({ contact, jobId }) {
  const row = jobById(jobId);
  const view = row && viewOf(row);
  const [text, setText] = useState(() => (view ? referralMessage({ contact, job: view.job, profile: profileNow(), parsed: view.resume && view.resume.parsed, match: view.match }) : ''));
  if (!view) return null;
  return html`<${Modal} title=${`Ask ${contact.name.split(' ')[0]} for a referral`} onClose=${closeModal} footer=${html`${contact.url && html`<a class="btn btn-secondary left" href=${contact.url} target="_blank" rel="noopener noreferrer"><${Icon} name="open_in_new" />Open profile</a>`}<${CopyButton} text=${text} variant="primary" size="">Copy message<//>`}>
    <p class="small muted mb-12">Send it as a LinkedIn message. A short, easy-to-refuse note works best.</p>
    <textarea class="textarea" rows="11" aria-label="Message" value=${text} onInput=${(e) => setText(e.currentTarget.value)}></textarea>
  <//>`;
}

function EditJob({ id }) {
  const row = jobById(id);
  const [f, setF] = useState(() => (row ? { title: row.title, company: row.company, apply_to: row.apply_to, apply_url: row.apply_url || (row.method === 'linkedin' ? '' : row.url) } : {}));
  const [errors, setErrors] = useState({});
  if (!row) return null;
  const input = (k, label, placeholder) => html`<${Field} label=${label} htmlFor=${`je-${k}`} error=${errors[k]}><input id=${`je-${k}`} class="input" value=${f[k]} placeholder=${placeholder} aria-invalid=${!!errors[k]} onInput=${(e) => { setF({ ...f, [k]: e.currentTarget.value }); setErrors({}); }} /><//>`;
  async function save() {
    const mail = f.apply_to.trim() ? emailsIn(f.apply_to)[0] : '';
    const link = f.apply_url.trim() ? cleanUrl(f.apply_url) : '';
    const e = {};
    if (!f.title.trim()) e.title = 'Type the job title';
    if (f.apply_to.trim() && !mail) e.apply_to = 'That email address doesn’t look right';
    if (f.apply_url.trim() && !link) e.apply_url = 'Paste a full link that starts with https://';
    setErrors(e);
    if (Object.keys(e).length) return;
    const method = mail ? 'email' : link ? (/linkedin\.com|lnkd\.in/.test(link) ? 'linkedin' : 'site') : row.linkedin_id ? 'linkedin' : 'unknown';
    try { await updateJob(row, { title: f.title.trim(), company: f.company.trim(), apply_to: mail, apply_url: link, method }); closeModal(); } catch { /* a toast says why */ }
  }
  return html`<${Modal} title="Edit this job" size="narrow" onClose=${closeModal} footer=${html`<${Button} variant="ghost" class="left" icon="delete" onClick=${async () => { closeModal(); await removeJob(row); navigate('/jobs'); }}>Remove<//><${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} onClick=${save}>Save<//>`}>
    <div class="col">${input('title', 'Job title')}${input('company', 'Company')}${input('apply_to', 'Apply by email to', 'careers@company.com')}${input('apply_url', 'Or apply at', 'https://…')}</div>
  <//>`;
}

function WhatHappens({ view }) {
  const { decision, app, match } = view;
  if (app || !match) return null;
  const why = decision.reasons.filter((r) => !r.ok);
  if (decision.action === 'send') return html`<${Note} tone="pos" icon="bolt"><b>Meets all your auto-apply rules.</b> You can still change the email before it goes out.<//>`;
  if (decision.action === 'review') return html`<${Note} tone="info" icon="pan_tool"><b>Worth applying — it needs you:</b> ${why.map((r) => r.text).join('. ')}.<//>`;
  return html`<${Note} icon="info"><b>Artha won’t apply to this by itself:</b> ${why.map((r) => r.text).join('. ')}.<//>`;
}

export default function Job({ query }) {
  const s = useJ();
  const row = jobById(query.id);
  useEffect(() => { if (row && row.description === undefined) loadDescription(row).catch(() => {}); }, [query.id, !!row]);
  const [note, setNote] = useState(null);
  if (!row) return html`<div class="page"><${Card}><${Empty} icon="work" title="That job isn’t in your list any more" action=${html`<a class="btn btn-primary" href="#/jobs">All jobs</a>`}>Old jobs you didn’t save are tidied up after two months.<//><//></div>`;
  const view = viewOf(row);
  const { job, match, app } = view;
  const live = app && app.status !== 'failed';
  const same = allViews().filter((v) => v.job.id !== job.id && v.job.company && v.job.company === job.company && ['new', 'saved'].includes(v.row.status)).slice(0, 3);
  return html`<div class="page j-job">
    <${Card} class="mb-16">
      <div class="j-head"><${Score} match=${match} size=${66} />
        <div class="grow"><h1 class="j-title" data-test="job-title">${job.title}</h1><div class="j-sub"><b>${job.company || 'Company not named'}</b>${facts(job) && html`<span class="muted"> · ${facts(job)}</span>`}</div>
          <div class="j-tags">${match && html`<${Badge} tone=${match.tone}>${match.label}<//>`}<${Badge} icon=${METHODS[job.method].icon}>${job.source === 'search' && job.method === 'unknown' ? 'Open the post to apply' : METHODS[job.method].how}<//><${Badge}>${SOURCES[job.source] || 'Added'} · ${agoText(job.foundAt)}<//>${job.notice && html`<${Badge}>${job.notice.text}<//>`}${live && html`<${AppBadge} app=${app} />`}</div>
          ${job.also.length > 0 && html`<p class="small muted mt-8">The post also lists ${listOf(job.also, 4)}. This is the one that fits your résumés best.</p>`}</div>
        ${!live && row.status !== 'applied' && html`<div class="row gap-8 j-head-act">
          <${Button} size="sm" variant="secondary" icon=${row.status === 'saved' ? 'bookmark_added' : 'bookmark'} onClick=${() => setJobStatus(row, row.status === 'saved' ? 'new' : 'saved')}>${row.status === 'saved' ? 'Saved' : 'Save'}<//>
          <${Button} size="sm" variant="secondary" icon="block" onClick=${async () => { if (row.status === 'skipped') { setJobStatus(row, 'new', { quiet: true }); return; } await setJobStatus(row, 'skipped'); navigate('/jobs'); }}>${row.status === 'skipped' ? 'Bring back' : 'Skip'}<//>
          <button class="icon-btn sm outlined" aria-label="Edit this job" title="Edit" onClick=${() => openModal('edit-job', { id: row.id })}><${Icon} name="edit" /></button></div>`}
      </div>
      ${job.risks.filter((r) => r.high).length > 0 && html`<div class="mt-16"><${Note} tone="neg" icon="warning"><b>This looks like a scam:</b> ${job.risks.map((r) => r.text.toLowerCase()).join(', ')}. Real employers never ask for money or ID before an offer.<//></div>`}
      ${row.status !== 'applied' && html`<div class="mt-16"><${WhatHappens} view=${view} /></div>`}
    <//>
    ${!view.resume ? html`<div class="stack"><${Card}><${Empty} icon="description" title=${mainResumes().length ? 'Switch on a résumé to see how you fit' : 'Add a résumé to see how you fit'} action=${html`<a class="btn btn-primary" href="#/resumes">Open résumés</a>`} /><//><${Description} view=${view} description=${row.description} /></div>` : html`<div class="grid">
      <div class="span-8 stack">
        ${live ? html`<${Card} title="Your application"><${ApplicationDetail} app=${app} /><//>`
      : job.method === 'email' ? html`<${EmailApply} key=${view.resume.id} view=${view} />` : html`<${ApplyKit} view=${view} />`}
        ${!live && html`<${Tailor} view=${view} description=${row.description} />`}
        <${Description} view=${view} description=${row.description} />
        <${Prep} view=${view} />
      </div>
      <div class="span-4 stack">
        <${Fit} view=${view} />
        ${!live && html`<${PickResume} view=${view} />`}
        <${People} view=${view} />
        <${Card} title="Your notes"><textarea class="textarea" rows="3" aria-label="Your notes" placeholder="Anything to remember about this job" value=${note ?? row.note} onInput=${(e) => setNote(e.currentTarget.value)} onBlur=${() => { if (note != null && note !== row.note) updateJob(row, { note: cut(note, 4000) }).catch(() => {}); }}></textarea><//>
        ${same.length > 0 && html`<${Card} title=${`More at ${job.company}`} class="tight"><div class="j-list">${same.map((v) => html`<${JobRow} key=${v.job.id} view=${v} end=${null} />`)}</div><//>`}
      </div>
    </div>`}
    ${rulesNow().mode === 'off' && s.mode === 'cloud' && html`<p class="xs muted mt-16">Auto-apply is off. <a href="#/autopilot">Change that</a></p>`}
  </div>`;
}

export const MODALS = { 'paste-desc': PasteDescription, referral: Referral, 'edit-job': EditJob };
