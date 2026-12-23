// Résumés: one per kind of job. Each is read on your device, checked for what recruiters and application systems trip over,
// and used unchanged unless you make a version for a job.
import { html, useRef, useState } from '../../../js/lib/ui.js';
import { navigate } from '../../../js/lib/router.js';
import { Card, Icon, Button, Badge, Empty, Field, Modal, Toggle, Note, Paper } from '../kit.js';
import { useJ, mainResumes, addResume, updateResume, replaceResume, removeResume, resumeFile, sentApps, confirmJ, openModal, closeModal, toast, allViews, agoText } from '../store.js';
import { readResumeFile, resumeFromText, saveFile } from '../files.js';
import { checkResume, checkTone } from '../core/checkup.js';
import { byResume, uncoveredRoles } from '../core/insights.js';
import { roleLabel, roleOf } from '../core/roles.js';
import { jobFrom } from '../core/rows.js';
import { arr, plural } from '../core/text.js';

const ACCEPT = '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const labelFor = (parsed) => { const own = [parsed.headline, parsed.title].find((t) => t && t.length < 40 && roleOf(t)); return own || (parsed.role ? roleLabel(parsed.role) : '') || 'My résumé'; };

export function Upload({ compact }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [over, setOver] = useState(false);
  const input = useRef(null);
  async function take(list) {
    const files = [...(list || [])].slice(0, 10);
    if (!files.length) return;
    setBusy(true);
    setErr('');
    const read = [];
    const bad = [];
    for (const f of files) { try { read.push(await readResumeFile(f)); } catch (e) { bad.push(`${files.length > 1 ? `${f.name}: ` : ''}${e.message}`); } }
    setBusy(false);
    setErr(bad.join(' '));
    if (input.current) input.current.value = '';
    if (read.length) openModal('resume-check', { items: read });
  }
  return html`<div>
    <label class=${`drop ${over ? 'on' : ''}`} style=${`display:block${compact ? ';padding:16px' : ''}`} onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files); }}>
      <${Icon} name="upload_file" /><div><b>${busy ? 'Reading…' : 'Choose your résumés'}</b></div><div class="small muted">PDF or Word (.docx) — pick several at once, one for each kind of job</div>
      <input ref=${input} type="file" accept=${ACCEPT} multiple class="hidden" onChange=${(e) => take(e.currentTarget.files)} data-test="resume-file" />
    </label>
    ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}
    <div class="row between mt-8 small"><span class="muted">Read on your device, saved in your Artha</span><button type="button" class="link-btn" onClick=${() => openModal('resume-paste')}>Paste text instead</button></div>
  </div>`;
}

/** Confirm what was read, and name the résumé after the job it's for. */
function CheckModal({ items }) {
  useJ();
  const [i, setI] = useState(0);
  const [label, setLabel] = useState(labelFor(items[0].parsed));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const it = items[i];
  const p = it.parsed;
  const c = checkResume(p, it.info);
  const role = p.role ? roleLabel(p.role) : '';
  const next = () => { if (i + 1 < items.length) { setI(i + 1); setLabel(labelFor(items[i + 1].parsed)); setErr(''); setBusy(false); } else closeModal(); };
  async function save() {
    if (!label.trim()) { setErr('Name it after the job it’s for, like “Data Engineer”.'); return; }
    if (mainResumes().some((r) => r.label.toLowerCase() === label.trim().toLowerCase())) { setErr(`You already have a “${label.trim()}” résumé. Use another name, or open that one and replace its file.`); return; }
    setBusy(true);
    try { await addResume(it, { label }); if (i + 1 >= items.length) toast('Saved — your jobs are scored again with it', { icon: 'task_alt', tone: 'success' }); next(); } catch { setBusy(false); }
  }
  return html`<${Modal} title=${items.length > 1 ? `Résumé ${i + 1} of ${items.length}` : 'Is this right?'} onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${next}>${items.length > 1 ? 'Skip this one' : 'Cancel'}<//><${Button} icon="check" loading=${busy} onClick=${save} data-test="resume-save">Save<//>`}>
    ${!it.resume && html`<div class="mb-12"><${Note} tone="warn" icon="warning">This doesn’t look like a résumé — is <b>${it.name}</b> the right file?<//></div>`}
    <${Field} label="What kind of job is it for?" htmlFor="rs-label" error=${err} hint="Artha uses this name to choose between your résumés"><input id="rs-label" class="input" value=${label} aria-invalid=${!!err} onInput=${(e) => { setLabel(e.currentTarget.value); setErr(''); }} data-test="resume-label" /><//>
    <div class="j-suggest mt-8">${[...new Set([p.title, role].filter(Boolean))].filter((x) => x !== label).map((x) => html`<button type="button" class="chip dashed" key=${x} onClick=${() => { setLabel(x); setErr(''); }}>${x}</button>`)}</div>
    <div class="j-read mt-12"><div class="label">What Artha read</div><dl>
      <dt>Name</dt><dd>${p.name || html`<span class="neg">Not found</span>`}</dd><dt>Experience</dt><dd>${p.years ? `${plural(p.years, 'year')}${p.title ? ` — ${p.title}${p.company ? ` at ${p.company}` : ''}` : ''}` : p.internMonths ? `${plural(p.internMonths, 'month')} of internships` : 'No dated jobs found'}</dd>
      <dt>Skills</dt><dd>${arr(p.skills).slice(0, 12).map((s) => s.label).join(', ') || 'None found'}${p.skills.length > 12 ? ` and ${p.skills.length - 12} more` : ''}</dd><dt>Check-up</dt><dd><${Badge} tone=${checkTone(c.score)}>${c.score} of 100<//> ${c.checks.some((x) => !x.ok) ? `${plural(c.checks.filter((x) => !x.ok).length, 'suggestion')}, shown after you save` : 'nothing to fix'}</dd></dl></div>
  <//>`;
}

function PasteModal() {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  return html`<${Modal} title="Paste your résumé" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} onClick=${() => { try { openModal('resume-check', { items: [resumeFromText(text)] }); } catch (e) { setErr(e.message); } }}>Read it<//>`}>
    <p class="small muted mb-12">Artha makes a clean, one-column PDF from it. Uploading your own file keeps your design.</p>
    <${Field} label="Résumé text" htmlFor="rs-text" error=${err}><textarea id="rs-text" class="textarea" rows="12" value=${text} aria-invalid=${!!err} onInput=${(e) => { setText(e.currentTarget.value); setErr(''); }}></textarea><//>
  <//>`;
}

export default function Resumes() {
  const s = useJ();
  const list = mainResumes();
  const stats = Object.fromEntries(byResume(sentApps(), s.resumes).map((r) => [r.key, r]));
  const best = {};
  for (const v of allViews()) if (v.match && ['review', 'send'].includes(v.decision.action) && ['new', 'saved'].includes(v.row.status)) best[v.match.resumeId] = (best[v.match.resumeId] || 0) + 1;
  const gaps = uncoveredRoles(s.jobs.map(jobFrom), list);
  if (!list.length) {
    return html`<div class="page"><div class="grid"><div class="span-7 stack"><${Card} title="Upload the résumés you already use" sub="AI Engineer, Data Engineer, Analyst… — whatever you apply for"><${Upload} /><//></div>
      <div class="span-5"><${Card} title="How it works"><ol class="steps"><li><b>Upload one for each role.</b> Artha reads the facts: experience, skills and results.</li><li><b>Every job is compared with all of them</b>, and the best one is used for that application.</li><li><b>Your file is sent unchanged.</b> When another wording would fit better, Artha suggests it and you decide.</li></ol><//></div></div></div>`;
  }
  return html`<div class="page"><div class="grid">
    <div class="span-8 stack"><div class="j-res" data-test="resume-list">${list.map((r) => {
      const c = checkResume(r.parsed, r.file_info || {});
      const st = stats[r.id];
      return html`<${Card} key=${r.id} class=${r.active === false ? 'off' : ''}>
        <div class="row between start gap-12"><div class="grow"><a class="j-res-t" href=${`#/resume?id=${r.id}`} data-test="resume-open">${r.label}</a><div class="xs muted truncate">Updated ${agoText(r.updated_at || r.created_at)} · ${r.file_name}</div></div><${Badge} tone=${checkTone(c.score)} icon="fact_check">${c.score}<//></div>
        <div class="j-tags mt-12">${r.parsed.skills.slice(0, 7).map((k) => html`<${Badge} key=${k.label}>${k.label}<//>`)}${r.parsed.skills.length > 7 && html`<span class="xs muted">+${r.parsed.skills.length - 7}</span>`}</div>
        <div class="j-res-n"><span><b class="num">${best[r.id] || 0}</b> open ${best[r.id] === 1 ? 'match' : 'matches'}</span><span><b class="num">${st ? st.applied : 0}</b> sent</span><span><b class="num">${st ? st.answered : 0}</b> answered</span></div>
        <div class="row between mt-12"><${Toggle} id=${`ra-${r.id}`} checked=${r.active !== false} onChange=${(on) => updateResume(r.id, { active: on })} label=${r.active === false ? 'Not used' : 'In use'} /><a class="btn btn-secondary btn-sm" href=${`#/resume?id=${r.id}`}>${c.checks.some((x) => !x.ok) ? 'Improve' : 'Open'}</a></div>
      <//>`; })}</div></div>
    <div class="span-4 stack">
      <${Card} title="Add another"><${Upload} compact /><//>
      ${gaps.length > 0 && html`<${Card} title="Jobs without a résumé of their own" sub="These keep turning up in your alerts"><ul class="j-ul">${gaps.slice(0, 5).map((g) => html`<li key=${g.role}><b>${g.label}</b> — ${plural(g.jobs, 'job')}</li>`)}</ul><p class="small muted mt-8">A résumé written for them would match far better than your current ones.</p><//>`}
    </div>
  </div></div>`;
}

const LEVEL = { high: ['neg', 'error'], medium: ['warn', 'warning'], low: ['info', 'info'] };
export function ResumePage({ query }) {
  const s = useJ();
  const r = s.resumes.find((x) => x.id === query.id);
  const [label, setLabel] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  if (!r) return html`<div class="page"><${Card}><${Empty} icon="description" title="That résumé was removed" action=${html`<a class="btn btn-primary" href="#/resumes">All résumés</a>`} /><//></div>`;
  const c = checkResume(r.parsed, r.file_info || {});
  const versions = s.resumes.filter((x) => x.parent_id === r.id && x.for_job);
  const todo = c.checks.filter((x) => !x.ok);
  async function download(x) { try { const f = await resumeFile(x); if (!saveFile(f.name, f.bytes, f.mime)) toast('Couldn’t save it here — open Artha in your phone’s browser', { tone: 'error' }); } catch (e) { toast(e.message, { tone: 'error' }); } }
  async function replace(e) {
    const f = e.currentTarget.files && e.currentTarget.files[0];
    e.currentTarget.value = '';
    if (!f) return;
    setBusy('replace');
    setErr('');
    try { const read = await readResumeFile(f); const was = c.score; await replaceResume(r, read); const now = checkResume(read.parsed, read.info).score; toast(now > was ? `Updated — check-up went from ${was} to ${now}` : 'Updated — your jobs are scored again with it', { icon: 'task_alt', tone: 'success' }); } catch (x) { setErr(x.message); } finally { setBusy(''); }
  }
  async function rename() { const v = (label || '').trim(); if (v && v !== r.label) { await updateResume(r.id, { label: v.slice(0, 80) }); toast('Renamed', { tone: 'success' }); } setLabel(null); }
  return html`<div class="page">
    <${Card} class="mb-16"><div class="j-head"><span class=${`j-check ${checkTone(c.score)}`}><b class="num">${c.score}</b><span>of 100</span></span>
      <div class="grow">${label != null ? html`<div class="row gap-8"><input class="input" style="max-width:340px" aria-label="Name" value=${label} onInput=${(e) => setLabel(e.currentTarget.value)} onKeyDown=${(e) => { if (e.key === 'Enter') rename(); if (e.key === 'Escape') setLabel(null); }} /><${Button} size="sm" onClick=${rename}>Save<//></div>` : html`<h1 class="j-title">${r.label}<button class="icon-btn sm" aria-label="Rename" title="Rename" onClick=${() => setLabel(r.label)}><${Icon} name="edit" /></button></h1>`}
        <div class="j-sub muted">${[r.parsed.years ? `${plural(r.parsed.years, 'year')} of experience` : 'No dated experience', plural(r.parsed.skills.length, 'skill'), r.file_info && r.file_info.pages ? plural(r.file_info.pages, 'page') : 'Word file'].join(' · ')}</div></div>
      <div class="row wrap gap-8"><${Button} size="sm" variant="secondary" icon="download" onClick=${() => download(r)}>Download<//><label class="btn btn-secondary btn-sm"><${Icon} name="upload_file" />${busy === 'replace' ? 'Reading…' : 'Replace file'}<input type="file" accept=${ACCEPT} class="hidden" onChange=${replace} data-test="resume-replace" /></label>
        <button class="icon-btn sm outlined" aria-label="Delete" title="Delete" onClick=${async () => { if (await confirmJ({ title: `Delete “${r.label}”?`, body: 'Applications you already sent stay in your history.', confirmLabel: 'Delete', tone: 'danger' })) { await removeResume(r); navigate('/resumes'); } }}><${Icon} name="delete" /></button></div></div>
      ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}<//>
    <div class="grid">
      <div class="span-7 stack">
        <${Card} title=${todo.length ? `${plural(todo.length, 'thing')} to improve` : 'Nothing to fix'} sub=${todo.length ? 'Fix them in your own file, then use “Replace file”' : 'Clear headings, dates and results — ready to send'}>
          <div class="j-checks" data-test="checks">${c.checks.map((x) => html`<div key=${x.id} class=${x.ok ? 'ok' : LEVEL[x.level][0]}><${Icon} name=${x.ok ? 'check_circle' : LEVEL[x.level][1]} /><div class="grow"><b>${x.title}</b>${x.detail && html`<div class="small muted">${x.detail}</div>`}${arr(x.items).length > 0 && html`<ul class="j-ul">${x.items.map((t) => html`<li key=${t}>${t}</li>`)}</ul>`}</div></div>`)}</div>
        <//>
        ${versions.length > 0 && html`<${Card} title="Versions made for a job"><div class="list">${versions.map((v) => html`<div class="list-row" key=${v.id}><span class="j-ic gold"><${Icon} name="task_alt" /></span><div class="grow"><b class="truncate">${v.label}</b><div class="xs muted">${agoText(v.created_at)}</div></div>${s.jobs.some((j) => j.id === v.for_job) && html`<a class="btn btn-ghost btn-sm" href=${`#/job?id=${v.for_job}`}>Job</a>`}<button class="icon-btn sm" aria-label="Download" title="Download" onClick=${() => download(v)}><${Icon} name="download" /></button><button class="icon-btn sm" aria-label="Delete" title="Delete" onClick=${() => removeResume(v)}><${Icon} name="delete" /></button></div>`)}</div><//>`}
        <${Card} title="Skills found" sub="Solid: shown in your work or projects. Outline: only listed."><div class="j-tags">${r.parsed.skills.map((k) => html`<span class=${`badge ${k.used ? 'brand' : 'j-line'}`} key=${k.label}>${k.label}</span>`)}</div><//>
      </div>
      <div class="span-5"><${Card} title="What software reads" sub="If something is missing or jumbled here, application systems miss it too"><${Paper} parsed=${r.parsed} /><//></div>
    </div>
  </div>`;
}

export const MODALS = { 'resume-check': CheckModal, 'resume-paste': PasteModal };
