// Profile & answers: what job posts and forms keep asking for. Typed once, used in emails, replies, the apply kit and the
// matching. Nothing here is ever invented: an empty field stays empty, and a post that needs it waits for you.
import { html, useEffect, useState } from '../../../js/lib/ui.js';
import { Card, Icon, Button, Field, Toggle, ChipsField } from '../kit.js';
import { useJ, profileNow, saveProfile, mainResumes, fillProfile, toast } from '../store.js';
import { CITY_NAMES } from '../core/places.js';
import { canonicalSkill } from '../core/skills.js';
import { arr } from '../core/text.js';

// What a post can ask for → where the answer is kept.
const ASK = {
  name: ['name', 'Your full name', 'Aarav Mehta'], title: ['title', 'Your current job title', 'Data Engineer'], total_exp: ['years', 'Total experience (years)', '2.5', 'number'], relevant_exp: ['relevantYears', 'Relevant experience (years)', '2', 'number'],
  ctc: ['ctc', 'Current CTC (₹ LPA)', '14'], ectc: ['ectc', 'Expected CTC (₹ LPA)', '22'], notice: ['noticeDays', 'Notice period in days (0 = can join now)', '30', 'number'], location: ['location', 'Current city', 'Bengaluru'],
  pref_location: ['cities', 'Preferred cities', 'Bengaluru, Pune'], linkedin: ['linkedin', 'LinkedIn profile link', 'https://www.linkedin.com/in/…'], github: ['github', 'GitHub link', 'https://github.com/…'], portfolio: ['website', 'Portfolio link', 'https://…'],
  reason: ['reason', 'Reason for change', 'Looking for larger-scale data work'], offers: ['offers', 'Offers in hand', 'None'], phone: ['phone', 'Phone number', '+91 …', 'tel'],
};
const asNumber = (v) => (String(v).trim() !== '' && /^\d+(?:\.\d+)?$/.test(String(v).trim()) ? Number(v) : String(v).trim());

export function AnswerInputs({ ids, value, onChange }) {
  return ids.filter((id) => ASK[id]).map((id) => { const [, label, hint, type = 'text'] = ASK[id]; return html`<${Field} key=${id} label=${label} htmlFor=${`ans-${id}`}><input id=${`ans-${id}`} class="input" type=${type} min="0" step="any" placeholder=${hint} value=${value[id] ?? ''} onInput=${(e) => onChange({ ...value, [id]: e.currentTarget.value })} /><//>`; });
}
export async function saveAnswers(answers) {
  const patch = {};
  for (const [id, v] of Object.entries(answers)) { if (!ASK[id] || !String(v).trim()) continue; const key = ASK[id][0]; patch[key] = key === 'cities' ? String(v).split(',').map((x) => x.trim()).filter(Boolean) : ['years', 'relevantYears', 'noticeDays', 'ctc', 'ectc'].includes(key) ? asNumber(v) : String(v).trim(); }
  if (Object.keys(patch).length) await saveProfile(patch);
}

const LINK = /^https?:\/\/\S+\.\S+/i;
export default function Profile() {
  const s = useJ();
  const saved = profileNow();
  const [p, setP] = useState(saved);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(p) !== JSON.stringify(saved);
  useEffect(() => { setP(profileNow()); }, [s.settings.profile]);
  const set = (k, v) => { setP({ ...p, [k]: v }); setErrors((e) => (e[k] ? { ...e, [k]: '' } : e)); };
  const input = (k, label, { type = 'text', placeholder = '', hint = '', full = false, num = false } = {}) => html`<${Field} label=${label} hint=${hint} error=${errors[k]} htmlFor=${`p-${k}`} class=${full ? 'full' : ''}>
    <input id=${`p-${k}`} class="input" type=${type} min="0" step="any" placeholder=${placeholder} aria-invalid=${!!errors[k]} value=${p[k] ?? ''} onInput=${(e) => set(k, num ? (e.currentTarget.value === '' ? '' : asNumber(e.currentTarget.value)) : e.currentTarget.value)} data-test=${`p-${k}`} /><//>`;
  async function save() {
    const e = {};
    if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) e.email = 'That email address doesn’t look right';
    if (p.phone && String(p.phone).replace(/\D/g, '').length < 10) e.phone = 'Type the whole number, with 10 digits';
    if (p.noticeDays !== '' && p.noticeDays != null && !(Number(p.noticeDays) >= 0 && Number(p.noticeDays) <= 365)) e.noticeDays = 'Type a number of days, like 30';
    if (p.gradYear && !(Number(p.gradYear) > 1960 && Number(p.gradYear) < 2045)) e.gradYear = 'Type a year, like 2024';
    if (p.minLpa && !(Number(p.minLpa) > 0)) e.minLpa = 'Type a number, like 12';
    for (const k of ['linkedin', 'github', 'website']) if (p[k] && !LINK.test(p[k])) e[k] = 'Paste the full link, starting with https://';
    setErrors(e);
    if (Object.keys(e).length) { const el = document.getElementById(`p-${Object.keys(e)[0]}`); if (el) el.focus(); return; }
    setBusy(true);
    const clean = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]).filter(([, v]) => v !== ''));
    // An employer you removed stays removed, even though your résumé still names it.
    clean.notEmployers = [...new Set([...arr(p.notEmployers), ...arr(saved.employers).filter((x) => !arr(p.employers).includes(x))])];
    try { await saveProfile({ ...Object.fromEntries(Object.keys(saved).filter((k) => !(k in clean)).map((k) => [k, undefined])), ...clean }); toast('Saved', { tone: 'success' }); } catch { /* a toast says why */ }
    setBusy(false);
  }
  const resumes = mainResumes();
  return html`<div class="page j-profile">
    <div class="grid">
      <div class="span-7 stack">
        <${Card} title="You" sub="Goes at the bottom of every application" action=${resumes.length > 0 && html`<${Button} size="sm" variant="ghost" icon="auto_fix_high" onClick=${async () => { const got = await fillProfile(resumes[0].parsed).catch(() => ({})); toast(Object.keys(got).length ? 'Filled in what was empty' : 'Nothing was empty that your résumé answers', { icon: 'info' }); }}>Fill from my résumé<//>`}>
          <div class="form-grid">${input('name', 'Full name', { placeholder: 'As on your résumé' })}${input('phone', 'Phone', { type: 'tel', placeholder: '+91 …' })}${input('email', 'Email', { type: 'email' })}${input('location', 'Current city', { placeholder: 'Bengaluru' })}${input('linkedin', 'LinkedIn link', { placeholder: 'https://www.linkedin.com/in/…' })}${input('github', 'GitHub link', { placeholder: 'Optional' })}${input('website', 'Portfolio link', { placeholder: 'Optional' })}${input('gradYear', 'Graduation year', { type: 'number', num: true, placeholder: '2024', hint: 'Some posts are for certain batches only' })}</div>
        <//>
        <${Card} title="Notice period and pay" sub="Used only when a post asks for it">
          <div class="form-grid">${input('noticeDays', 'Notice period (days)', { type: 'number', num: true, placeholder: '30', hint: '0 if you can join now' })}${input('minLpa', 'Don’t apply below (₹ LPA)', { type: 'number', num: true, placeholder: 'Optional', hint: 'Only when a post says its pay' })}${input('ctc', 'Current CTC (₹ LPA)', { num: true, placeholder: '14' })}${input('ectc', 'Expected CTC (₹ LPA)', { num: true, placeholder: '22' })}${input('years', 'Total experience (years)', { type: 'number', num: true, placeholder: resumes[0] ? String(resumes[0].parsed.years) : '', hint: resumes[0] ? `Empty: counted from your résumé (${resumes[0].parsed.years})` : '' })}${input('relevantYears', 'Relevant experience (years)', { type: 'number', num: true, placeholder: 'Same as total' })}</div>
        <//>
        <${Card} title="Answers recruiters ask for">
          <div class="form-grid">${input('reason', 'Reason for change', { full: true, placeholder: 'Looking for larger-scale data work' })}${input('offers', 'Offers in hand', { full: true, placeholder: 'None' })}${input('availability', 'When you can talk', { full: true, placeholder: 'I’m free on weekdays after 6 pm', hint: 'Used when a recruiter asks to schedule a call' })}</div>
        <//>
      </div>
      <div class="span-5 stack">
        <${Card} title="What you’re looking for">
          <div class="col">
            <${ChipsField} id="p-roles" label="Job titles" value=${arr(p.roles)} onChange=${(v) => set('roles', v)} placeholder="Data Engineer, AI Engineer…" hint="Used to pick openings at the companies you watch" />
            <${ChipsField} id="p-cities" label="Cities you’d work in" value=${arr(p.cities)} onChange=${(v) => set('cities', v)} placeholder="Bengaluru, Pune…" suggestions=${arr(p.cities).length ? [] : CITY_NAMES.slice(0, 6)} />
            <${Toggle} id="p-relocate" checked=${!!p.relocate} onChange=${(v) => set('relocate', v)} label="I’d move to another city" />
            <${Toggle} id="p-remote" checked=${p.remoteOk !== false} onChange=${(v) => set('remoteOk', v)} label="Remote jobs are fine" />
          </div>
        <//>
        <${Card} title="Never apply to" sub="Your current employer and client — from your résumé">
          <${ChipsField} id="p-employers" label="Companies" value=${arr(p.employers)} onChange=${(v) => set('employers', v)} placeholder="Your current company" hint="More companies to skip: Auto-apply → Never apply to" />
        <//>
        <${Card} title="Skills you confirmed" sub="Things you know that aren’t in a résumé yet">
          <${ChipsField} id="p-skills" label="Skills" value=${arr(p.skills)} onChange=${(v) => set('skills', v)} clean=${(x) => canonicalSkill(x.trim()) || x.trim()} placeholder="Kubernetes, Kafka…" hint="Add only what you can talk about in an interview" />
        <//>
      </div>
    </div>
    <div class=${`j-savebar ${dirty ? 'on' : ''}`}><span class="small grow">You have unsaved changes</span><${Button} variant="ghost" onClick=${() => { setP(saved); setErrors({}); }}>Undo<//><${Button} icon="save" loading=${busy} onClick=${save} data-test="profile-save">Save<//></div>
    <p class="xs muted mt-16"><${Icon} name="lock" size=${14} /> Saved in your own Artha account. It leaves Artha only inside emails you allow.</p>
  </div>`;
}
