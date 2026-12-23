// Artha Jobs UI kit: Artha's own primitives (same look as the money app) + a few pieces for jobs and applications.
import { html, cx, useState, useRef } from '../../js/lib/ui.js';
import { Icon, Button, IconButton, Card, CardLink, Field, Toggle, Segmented, Badge, Empty, Modal, Spinner, Chip, Logo, Avatar, Brand, useCopy } from '../../js/components/common.js';
import { useJ, dismissToast, agoText } from './store.js';
import { levelOf, yearsText } from './core/match.js';
import { salaryLabel } from './core/jobpost.js';
import { arr } from './core/text.js';
import { diffWords } from './core/docx.js';

export { Icon, Button, IconButton, Card, CardLink, Field, Toggle, Segmented, Badge, Empty, Modal, Spinner, Chip, Logo, Avatar, Brand, useCopy };

const COLOR = { pos: '#13795b', brand: '#1a7a63', warn: '#b0730f', neg: '#c2492a' };

/** Match score as a small ring: "86" with the colour of its level. */
export function Score({ match, size = 46 }) {
  if (!match) return html`<span class="j-score none" style=${`width:${size}px;height:${size}px`} title="Add a résumé to see how well you fit">–</span>`;
  const tone = match.tone || levelOf(match.score)[2];
  const r = (size - 5) / 2;
  const c = 2 * Math.PI * r;
  return html`<span class="j-score" style=${`width:${size}px;height:${size}px;color:${COLOR[tone]}`} title=${`${match.score}% match — ${match.label}`}>
    <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} aria-hidden="true"><circle cx=${size / 2} cy=${size / 2} r=${r} fill="none" stroke="currentColor" stroke-opacity="0.16" stroke-width="4" /><circle cx=${size / 2} cy=${size / 2} r=${r} fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-dasharray=${`${(c * match.score) / 100} ${c}`} transform=${`rotate(-90 ${size / 2} ${size / 2})`} /></svg>
    <b class="num">${match.score}</b>
  </span>`;
}

export const METHODS = {
  email: { label: 'Email', icon: 'mail', how: 'Artha can email it for you' }, linkedin: { label: 'LinkedIn', icon: 'work', how: 'You press Apply on LinkedIn' }, site: { label: 'Company site', icon: 'language', how: 'A form on the company’s site' },
  form: { label: 'Online form', icon: 'list_alt', how: 'An online form' }, dm: { label: 'Direct message', icon: 'chat', how: 'The post asks for a message' }, unknown: { label: 'Not said', icon: 'help', how: 'The post doesn’t say how to apply' }, other: { label: 'Other', icon: 'work', how: '' },
};
export const SOURCES = { linkedin: 'LinkedIn email', phone: 'LinkedIn app', post: 'LinkedIn post', search: 'Found by Google', share: 'Shared by you', site: 'Company site', manual: 'Added by you', import: 'LinkedIn export' };

/** "Bengaluru · Hybrid · ₹20–28 LPA · 2–4 years" */
export function facts(job) {
  const mode = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' }[job.mode];
  const place = arr(job.cities).length ? arr(job.cities).slice(0, 3).join(' / ') : job.location;
  return [place && !(mode === 'Remote' && /^remote$/i.test(place)) ? place : '', mode, salaryLabel(job.salary) || job.pay, yearsText(job.years), job.employment === 'internship' ? 'Internship' : job.employment === 'contract' ? 'Contract' : ''].filter(Boolean).join(' · ');
}

/** One job in a list. `end` replaces the default status on the right. */
export function JobRow({ view, end, href, onOpen }) {
  const { job, match, resume, app, people } = view;
  const go = href || `#/job?id=${job.id}`;
  return html`<a class="j-row" href=${go} onClick=${onOpen} data-test="job-row">
    <${Score} match=${match} />
    <span class="grow">
      <b class="j-row-t">${job.title}</b>
      <span class="j-row-c">${job.company || 'Company not named'}${facts(job) ? html`<span class="muted"> · ${facts(job)}</span>` : ''}</span>
      <span class="j-row-m">
        <${Badge} icon=${METHODS[job.method].icon}>${METHODS[job.method].label}<//>
        ${resume && html`<${Badge} tone="brand" icon="description">${resume.label}<//>`}
        ${people.length > 0 && html`<${Badge} tone="gold" icon="group">You know ${people.length === 1 ? people[0].name.split(' ')[0] : `${people.length} people`}<//>`}
        ${job.risks.some((r) => r.high) && html`<${Badge} tone="neg" icon="warning">Looks like a scam<//>`}
        <span class="xs muted">${agoText(job.foundAt)}</span>
      </span>
    </span>
    ${end !== undefined ? end : html`<${JobStatus} view=${view} app=${app} />`}
  </a>`;
}

export const APP_STATUS = { queued: ['Going out', 'info', 'schedule_send'], sending: ['Sending', 'info', 'outbox'], sent: ['Applied', 'pos', 'check'], done: ['Applied', 'pos', 'check'], failed: ['Not sent', 'neg', 'error'], cancelled: ['Cancelled', '', 'block'] };
export const STAGE_TONE = { applied: ['Applied', ''], replied: ['In touch', 'info'], interview: ['Interview', 'gold'], offer: ['Offer', 'pos'], rejected: ['Not selected', 'neg'] };
/** Where an application stands, as a badge. */
export function AppBadge({ app }) {
  if (app.status === 'sent' || app.status === 'done') { const [t, tone] = STAGE_TONE[app.stage] || STAGE_TONE.applied; return html`<${Badge} tone=${tone || 'pos'} icon=${app.stage === 'applied' ? 'check' : undefined}>${t}<//>`; }
  const [t, tone, icon] = APP_STATUS[app.status] || APP_STATUS.done;
  return html`<${Badge} tone=${tone} icon=${icon}>${t}<//>`;
}
function JobStatus({ view }) {
  const { app, decision, job } = view;
  if (app) return html`<${AppBadge} app=${app} />`;
  if (view.row.status === 'applied') return html`<${Badge} tone="pos" icon="check">Applied<//>`;
  if (view.row.status === 'skipped') return html`<${Badge}>Skipped<//>`;
  if (['review', 'send'].includes(decision.action)) return html`<${Badge} tone="warn" icon=${job.method === 'email' ? 'approval' : 'touch_app'}>${job.method === 'email' ? 'Needs your OK' : 'Ready to apply'}<//>`;
  return html`<span class="j-row-why xs muted">${(decision.reasons.find((r) => !r.ok) || {}).text || ''}</span>`;
}

/** Old text struck out, new text highlighted: word by word for small changes, one after the other for a rewrite. */
export function Diff({ before = '', after = '' }) {
  if (!before) return html`<p class="j-diff"><ins>${after}</ins></p>`;
  const parts = diffWords(before, after);
  const kept = parts.reduce((n, d) => n + (d.keep ? d.keep.trim().length : 0), 0);
  if (kept < Math.min(before.length, after.length) * 0.6) return html`<div class="j-diff"><p><del>${before}</del></p><p class="mt-4"><ins>${after}</ins></p></div>`;
  return html`<p class="j-diff">${parts.map((d) => (d.keep !== undefined ? d.keep : d.drop !== undefined ? html`<del>${d.drop}</del>` : html`<ins>${d.add}</ins>`))}</p>`;
}

/** A line to copy with one press. */
export function CopyRow({ label, value, wide }) {
  const [copied, copy] = useCopy();
  if (!value) return null;
  return html`<div class=${cx('j-copy', wide && 'wide')}>
    <span class="grow"><span class="xs muted">${label}</span><b>${value}</b></span>
    <button type="button" class="icon-btn sm" aria-label=${`Copy ${label}`} title="Copy" onClick=${() => copy(value)}><${Icon} name=${copied ? 'check' : 'content_copy'} /></button>
  </div>`;
}
export function CopyButton({ text, children = 'Copy', ...rest }) {
  const [copied, copy] = useCopy();
  return html`<${Button} size="sm" variant="secondary" icon=${copied ? 'check' : 'content_copy'} onClick=${() => copy(text)} ...${rest}>${copied ? 'Copied' : children}<//>`;
}

/** Type something and press Enter (or +) to add it to a list of chips. */
export function ChipsField({ id, label, hint, value = [], onChange, placeholder, suggestions = [], clean = (x) => x.trim() }) {
  const [text, setText] = useState('');
  const box = useRef(null);
  const add = (raw) => {
    const items = String(raw).split(/[,\n]/).map(clean).filter(Boolean).filter((x) => !value.some((v) => v.toLowerCase() === x.toLowerCase()));
    if (items.length) onChange([...value, ...items]);
    setText('');
  };
  const left = suggestions.filter((s) => !value.some((v) => v.toLowerCase() === s.toLowerCase())).slice(0, 8);
  return html`<div class="field">
    <label for=${id}>${label}</label>
    <div class="j-chips-box" onClick=${(e) => { if (e.target === e.currentTarget && box.current) box.current.focus(); }}>
      ${value.map((v) => html`<span class="j-chip" key=${v}>${v}<button type="button" aria-label=${`Remove ${v}`} onClick=${() => onChange(value.filter((x) => x !== v))}><${Icon} name="close" /></button></span>`)}
      <input id=${id} ref=${box} value=${text} placeholder=${value.length ? '' : placeholder} onInput=${(e) => setText(e.currentTarget.value)}
        onKeyDown=${(e) => { if ((e.key === 'Enter' || e.key === ',') && text.trim()) { e.preventDefault(); add(text); } if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1)); }} onBlur=${() => text.trim() && add(text)} />
    </div>
    ${left.length > 0 && html`<div class="j-suggest">${left.map((s) => html`<button type="button" class="chip dashed" key=${s} onClick=${() => add(s)}><${Icon} name="add" />${s}</button>`)}</div>`}
    ${hint && html`<span class="hint">${hint}</span>`}
  </div>`;
}

/** Numbered how-to steps. */
export const Steps = ({ children }) => html`<ol class="j-steps">${children}</ol>`;
export const Step = ({ n, children }) => html`<li><span class="j-step-n">${n}</span><span class="grow">${children}</span></li>`;

export function Note({ tone = '', icon = 'info', children }) { return html`<div class=${cx('callout', tone)}><${Icon} name=${icon} /><div class="grow">${children}</div></div>`; }

/** Horizontal bars for comparisons: rows [{ label, value (0–1), text }]. */
export function Bars({ rows, tone = '' }) {
  return html`<div class="j-bars">${rows.map((r) => html`<div class="j-bar-row" key=${r.label}><span class="truncate" title=${r.label}>${r.label}</span><span class=${cx('j-bar', r.tone || tone)}><i style=${`width:${Math.max(2, Math.round(Math.min(1, r.value) * 100))}%`}></i></span><b class="num">${r.text}</b></div>`)}</div>`;
}

/** A résumé as application software reads it: plain headings and lines, laid out like a page. */
export function Paper({ parsed, sections, name }) {
  const list = sections || parsed.sections;
  return html`<div class="j-paper">
    <h4>${name || parsed.name || 'Your name'}</h4>
    <p class="j-paper-c">${[parsed.email, parsed.phone, parsed.location, parsed.linkedin && 'LinkedIn', parsed.github && 'GitHub'].filter(Boolean).join('  |  ')}</p>
    ${list.filter((s) => s.id !== 'header' && s.lines.length).map((s, i) => html`<section key=${i}><h5>${s.title}</h5>${s.lines.map((l, j) => { const [a, ...b] = l.text.split('\t'); return l.bullet ? html`<p class="b" key=${j}>${l.text.replace(/\t/g, ' ')}</p>` : html`<p key=${j} class=${b.length ? 'two' : ''}><span>${a}</span>${b.length > 0 && html`<span>${b.join('  ')}</span>`}</p>`; })}</section>`)}
  </div>`;
}

export function Toasts() {
  const s = useJ();
  return html`<div class="toasts" aria-live="polite">
    ${s.toasts.map((t) => html`<div class=${cx('toast', t.tone)} key=${t.id}>
      <${Icon} name=${t.icon || ({ success: 'check_circle', error: 'error', warn: 'warning' }[t.tone] || 'info')} fill />
      <span class="grow">${t.message}</span>
      ${t.action && html`<button onClick=${() => { t.action.onClick(); dismissToast(t.id); }}>${t.action.label}</button>`}
    </div>`)}
  </div>`;
}

export function DialogHost() {
  const { dialog: d } = useJ();
  if (!d) return null;
  return html`<${Modal} title=${d.title} size="narrow" onClose=${() => d.resolve(false)}
    footer=${html`<${Button} variant="ghost" onClick=${() => d.resolve(false)}>${d.cancelLabel || 'Cancel'}<//>
      <${Button} variant=${d.tone === 'danger' ? 'danger-solid' : 'primary'} onClick=${() => d.resolve(true)}>${d.confirmLabel || 'Confirm'}<//>`}>
    <div class="muted" style="font-size:14px">${d.body}</div>
  <//>`;
}
