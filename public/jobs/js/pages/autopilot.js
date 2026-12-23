// Auto-apply: you choose whether Artha may send by itself, and every rule it has to pass first. The preview runs the same
// decision code as the server on your current jobs, so there are no surprises.
import { html, useEffect, useMemo, useState } from '../../../js/lib/ui.js';
import { Card, Icon, Button, Badge, Field, Toggle, ChipsField, Note, Bars } from '../kit.js';
import { useJ, rulesNow, saveRules, mainResumes, gmailState, allViews, confirmJ, toast, tzNow, profileNow, cleanMail, waiting, approveAll } from '../store.js';
import { cleanRules, decide } from '../core/autopilot.js';
import { matchJob } from '../core/match.js';
import { applicationEmail } from '../core/letters.js';
import { arr, plural, listOf } from '../core/text.js';

const MODES = [
  ['off', 'visibility', 'Just show me jobs', 'Artha collects and scores jobs. It never prepares or sends anything by itself.'],
  ['ask', 'pan_tool', 'Ask me first', 'Artha writes each email and picks the résumé. Nothing goes out until you press Approve.'],
  ['auto', 'bolt', 'Apply for me', 'When a post gives an email address and passes every rule below, the application goes out by itself. You get time to undo.'],
];
const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];

/** What would happen to your open jobs with these rules. */
function usePreview(rules) {
  const s = useJ();
  return useMemo(() => {
    const out = { send: [], review: [], list: [] };
    const profile = profileNow();
    const apps = s.applications.filter((a) => a.kind !== 'follow');
    for (const v of allViews()) {
      if (v.app || !['new', 'saved'].includes(v.row.status) || !v.match) continue;
      const match = matchJob(v.job, { id: v.resume.id, label: v.resume.label, parsed: v.resume.parsed }, profile, rules);
      const letter = v.job.method === 'email' ? applicationEmail({ job: v.job, resume: v.resume, profile, match, extraLine: rules.extraLine }) : null;
      out[decide({ job: v.job, match, letter, rules, applications: apps, tz: tzNow(), connected: true }).action].push(v);
    }
    return out;
  }, [JSON.stringify(rules), s.version]);
}

export default function Autopilot() {
  const s = useJ();
  const saved = rulesNow();
  const chosen = !!(s.settings.rules && s.settings.rules.mode);
  const [r, setR] = useState(saved);
  useEffect(() => { setR(rulesNow()); }, [s.settings.rules]);
  const clean = cleanRules(r);
  const dirty = JSON.stringify(clean) !== JSON.stringify(saved);
  const pre = usePreview(clean);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setR({ ...r, [k]: v });
  const g = gmailState();

  async function choose(mode) {
    if (mode === 'auto' && saved.mode !== 'auto') {
      const ok = await confirmJ({ title: 'Let Artha apply for you?', confirmLabel: 'Yes, apply for me', body: html`<p>Applications go out from <b>your own Gmail</b>, in your name, without asking each time — only when a job passes all the rules on this page.</p>
        <ul class="j-ul mt-8"><li>At most ${saved.perDay} a day, ${saved.from}–${saved.to}, never in a burst</li><li>${saved.undoMin} minutes to cancel each one</li><li>Never to your current employer, never with missing details, never to posts that look like a scam</li><li>LinkedIn Easy Apply and company forms still need your tap</li></ul>` });
      if (!ok) return;
    }
    await saveRules({ mode, paused: false }).then(() => toast({ off: 'Artha now only lists jobs', ask: 'Artha will ask you before anything goes out', auto: 'Auto-apply is on' }[mode], { icon: mode === 'auto' ? 'bolt' : 'check_circle', tone: 'success' })).catch(() => {});
    if (mode === 'auto') {
      const ready = waiting().mail.filter(cleanMail);
      if (ready.length && await confirmJ({ title: `${plural(ready.length, 'job')} in your list already ${ready.length === 1 ? 'passes' : 'pass'} your rules`, body: `${listOf(ready.map((v) => v.job.company || v.job.title), 4)}. Apply to ${ready.length === 1 ? 'it' : 'them'} too?`, confirmLabel: 'Yes, apply', cancelLabel: 'No, only new ones' })) await approveAll(ready);
    }
  }
  async function save() {
    setBusy(true);
    const { mode, paused, ...rest } = clean;
    try { await saveRules(chosen ? { ...rest, paused } : rest); toast('Rules saved', { tone: 'success' }); } catch { /* a toast says why */ }
    setBusy(false);
  }
  const slider = (k, label, min, max, step, text, hint) => html`<div class="field"><label for=${`r-${k}`}>${label}<b class="num j-val">${text(clean[k])}</b></label><input id=${`r-${k}`} class="j-range" type="range" min=${min} max=${max} step=${step} value=${clean[k]} onInput=${(e) => set(k, Number(e.currentTarget.value))} data-test=${`r-${k}`} />${hint && html`<span class="hint">${hint}</span>`}</div>`;
  const total = pre.send.length + pre.review.length + pre.list.length;
  return html`<div class="page j-auto">
    ${(g.id === 'off' || g.id === 'waiting') && html`<div class="mb-16"><${Note} tone="warn" icon="mail"><b>Connect Gmail first.</b> Applications go out from your own address, so nothing can be sent until it’s connected. <a href="#/connect">Connect Gmail</a><//></div>`}
    <div class="j-modes" role="radiogroup" aria-label="How to apply">${MODES.map(([id, icon, title, body]) => html`<button type="button" role="radio" aria-checked=${chosen && saved.mode === id} key=${id} class=${chosen && saved.mode === id ? 'on' : ''} onClick=${() => choose(id)} data-test=${`mode-${id}`}><span class="j-ic"><${Icon} name=${icon} /></span><b>${title}</b><span>${body}</span>${chosen && saved.mode === id && html`<${Badge} tone="pos" icon="check">Chosen<//>`}</button>`)}</div>
    ${saved.mode === 'auto' && saved.paused && html`<div class="mt-16"><${Note} tone="warn" icon="pause"><b>Paused.</b> Nothing goes out by itself. <button type="button" class="link-btn" onClick=${() => saveRules({ paused: false })}>Resume</button><//></div>`}
    <div class="grid mt-20">
      <div class="span-8 stack">
        <${Card} title="Which jobs" sub="A job must pass all of these before anything is sent">
          <div class="form-grid">
            ${slider('minScore', 'Lowest match to apply', 50, 95, 1, (v) => `${v}%`, '75% is a good start: most of the asked skills, the right role and experience')}
            ${slider('maxGap', 'Missing experience that’s still fine', 0, 5, 0.5, (v) => (v ? `${v} ${v === 1 ? 'year' : 'years'}` : 'none'), 'A post asks 3 years and you have 2: that’s one year')}
          </div>
          <div class="col mt-16">
            <${ChipsField} id="r-exclude" label="Never apply to" value=${arr(r.exclude)} onChange=${(v) => set('exclude', v)} placeholder="Company names" hint=${arr(profileNow().employers).length ? `Your current employer is always skipped: ${listOf(profileNow().employers, 3)}` : 'Your current employer is skipped once it’s in your profile'} />
            <${ChipsField} id="r-words" label="Skip titles with these words" value=${arr(r.excludeWords)} onChange=${(v) => set('excludeWords', v)} placeholder="intern, night shift, sales…" />
            <${Toggle} id="r-personal" checked=${clean.personalMail} onChange=${(v) => set('personalMail', v)} label="Also send to personal addresses (gmail.com…)" />
            <p class="xs muted" style="margin-top:-6px">Off is safer: those wait for your OK, because scams use them too.</p>
          </div>
        <//>
        <${Card} title="When and how many">
          <div class="form-grid">
            ${slider('perDay', 'At most per day', 1, 30, 1, (v) => String(v), 'A few good ones beat many: recruiters notice mass applications')}
            ${slider('undoMin', 'Time to undo', 5, 240, 5, (v) => (v < 60 ? `${v} min` : `${Math.round(v / 6) / 10} h`), 'How long an email waits before it goes')}
            <${Field} label="Send between" htmlFor="r-from"><div class="row gap-8"><input id="r-from" class="input" type="time" value=${r.from} onInput=${(e) => set('from', e.currentTarget.value)} /><span class="muted">and</span><input class="input" type="time" aria-label="until" value=${r.to} onInput=${(e) => set('to', e.currentTarget.value)} /></div><//>
            <div class="field"><span class="field-label">On these days</span><div class="j-days">${DAYS.map(([d, l]) => html`<button type="button" key=${d} aria-pressed=${clean.days.includes(d)} class=${clean.days.includes(d) ? 'on' : ''} onClick=${() => set('days', clean.days.includes(d) ? clean.days.filter((x) => x !== d) : [...clean.days, d])}>${l}</button>`)}</div></div>
            ${slider('againDays', 'Same company again after', 7, 365, 1, (v) => `${v} days`)}
            ${slider('followUpDays', 'Suggest a follow-up after', 3, 30, 1, (v) => `${v} days`)}
          </div>
        <//>
        <${Card} title="In every email"><${Field} label="An extra line (optional)" htmlFor="r-extra" hint="Added before “My résumé is attached”. Example: I’m in Bengaluru and can come to the office any day."><input id="r-extra" class="input" maxlength="300" value=${r.extraLine} onInput=${(e) => set('extraLine', e.currentTarget.value)} /><//><//>
      </div>
      <div class="span-4 stack">
        <${Card} title="With these rules" sub=${total ? `Your ${plural(total, 'open job')} right now` : 'No open jobs to test on yet'}>
          ${total > 0 && html`<${Bars} rows=${[{ label: clean.mode === 'auto' && !clean.paused ? 'Sent for you' : 'Would be sent', value: pre.send.length / total, text: String(pre.send.length), tone: 'pos' }, { label: 'Need you', value: pre.review.length / total, text: String(pre.review.length), tone: 'warn' }, { label: 'Only listed', value: pre.list.length / total, text: String(pre.list.length) }]} />
            ${clean.mode === 'ask' && html`<p class="xs muted mt-12">With “Ask me first”, everything that passes waits for your OK.</p>`}
            <ul class="j-ul mt-12">${pre.send.slice(0, 4).map((v) => html`<li key=${v.job.id}><a href=${`#/job?id=${v.job.id}`}>${v.job.title}${v.job.company ? ` at ${v.job.company}` : ''}</a></li>`)}</ul>`}
        <//>
        <${Card} title="It always stops when…"><ul class="j-ul">${['details the post asks for are missing', 'only the job’s title is known', 'the post asks for money or ID, or looks like a scam', 'you applied to that company recently', 'it’s your current employer or client', 'the match is below your minimum'].map((t) => html`<li key=${t}>${t}</li>`)}</ul><p class="xs muted mt-12">The email uses only facts from your résumé. AI-written text is never sent by itself.</p><//>
        ${!mainResumes().length && html`<${Note} tone="warn" icon="description"><a href="#/resumes">Add a résumé</a> — without one there’s nothing to send.<//>`}
      </div>
    </div>
    <div class=${`j-savebar ${dirty ? 'on' : ''}`}><span class="small grow">Rules changed</span><${Button} variant="ghost" onClick=${() => setR(saved)}>Undo<//><${Button} icon="save" loading=${busy} onClick=${save} data-test="rules-save">Save rules<//></div>
  </div>`;
}
