// Shared UI primitives.
import { html, cx, createPortal, useEffect, useRef, useState } from '../lib/ui.js';
import { money, signedPct, initials } from '../lib/format.js';
import { periodLabel } from '../lib/dates.js';
import { useStore, getDerived, setPeriodOffset, dismissToast } from '../data/store.js';

export function Icon({ name, fill = false, size, class: klass = '', title }) {
  return html`<span class=${cx('ms', fill && 'fill', klass)} style=${size ? `font-size:${size}px` : undefined} aria-hidden=${title ? undefined : 'true'} title=${title}>${name}</span>`;
}

export function Logo({ size = 22 }) {
  return html`<svg viewBox="0 0 24 24" width=${size} height=${size} aria-hidden="true">
    <path d="M3.6 16.8c2.7 0 3.7-6.3 6.6-6.3 2.5 0 2.7 3.3 5.2 3.3 1.7 0 2.7-1.7 3.7-3.9" stroke="#fff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="19.3" cy="9.4" r="2" fill="#E9CF8F" />
  </svg>`;
}

export function Brand({ href = '#/', sub = 'Personal wealth' }) {
  return html`<a class="brand" href=${href} aria-label="Artha home">
    <span class="brand-mark"><${Logo} /></span>
    <span class="brand-name">Artha<small>${sub}</small></span>
  </a>`;
}

export function Button({ variant = 'primary', size, icon, iconRight, loading, block, class: klass, children, type = 'button', disabled, ...rest }) {
  return html`<button type=${type} class=${cx('btn', `btn-${variant}`, size && `btn-${size}`, block && 'btn-block', klass)} ...${rest} disabled=${!!(loading || disabled)}>
    ${loading ? html`<span class="spinner"></span>` : icon && html`<${Icon} name=${icon} />`}
    ${children}
    ${iconRight && html`<${Icon} name=${iconRight} />`}
  </button>`;
}

export function IconButton({ icon, label, size, outlined, class: klass, fill, ...rest }) {
  return html`<button type="button" class=${cx('icon-btn', size, outlined && 'outlined', klass)} aria-label=${label} title=${label} ...${rest}><${Icon} name=${icon} fill=${fill} /></button>`;
}

export function Card({ title, sub, action, children, class: klass, id, style }) {
  return html`<section class=${cx('card', klass)} id=${id} style=${style}>
    ${(title || action) && html`<div class="card-head">
      <div class="grow">${title && html`<h3 class="card-title">${title}</h3>`}${sub && html`<p class="card-sub">${sub}</p>`}</div>
      ${action}
    </div>`}
    ${children}
  </section>`;
}

export function CardLink({ href, children = 'View all' }) {
  return html`<a class="card-link" href=${'#' + href}>${children}<${Icon} name="chevron_right" /></a>`;
}

export function Money({ value, sign, compact, decimals, class: klass }) {
  return html`<span class=${cx('num', klass)}>${money(value, { sign, compact, decimals })}</span>`;
}

/** ratio change; inverse=true means "up is bad" (spending). */
export function Delta({ value, inverse = false, suffix = '' }) {
  if (value == null || !Number.isFinite(value)) return null;
  if (Math.abs(value) < 0.005) return html`<span class="delta flat">0%${suffix}</span>`;
  const up = value > 0;
  const good = inverse ? !up : up;
  return html`<span class=${cx('delta', good ? 'good' : 'bad')}><${Icon} name=${up ? 'arrow_upward' : 'arrow_downward'} />${signedPct(value).replace(/^[+\u2212]/, '')}${suffix}</span>`;
}

export function Bar({ value, state = 'ok', marker, thick, thin }) {
  const w = Math.max(0, Math.min(1, value || 0)) * 100;
  return html`<div class=${cx('bar', state, thick && 'thick', thin && 'thin')} role="progressbar" aria-valuenow=${Math.round(w)} aria-valuemin="0" aria-valuemax="100">
    <i style=${`width:${w}%`}></i>
    ${marker != null && marker > 0 && marker < 1 && html`<span class="marker" style=${`left:${marker * 100}%`} title="Where you should be today"></span>`}
  </div>`;
}

export function CatIcon({ cat, size, icon, color }) {
  const c = color || (cat && cat.color) || '#9AA1A9';
  const name = icon || (cat && cat.icon) || 'help';
  return html`<span class=${cx('cat-icon', size)} style=${`--c:${c}`}><${Icon} name=${name} /></span>`;
}

export function Chip({ color = '#8a919b', icon, children, onClick, class: klass, title }) {
  const Tag = onClick ? 'button' : 'span';
  return html`<${Tag} type=${onClick ? 'button' : undefined} class=${cx('chip', klass)} style=${`--c:${color}`} onClick=${onClick} title=${title}>
    ${icon && html`<${Icon} name=${icon} />`}<span class="truncate">${children}</span>
  <//>`;
}

export function CategoryChip({ cat, onClick }) {
  if (!cat) return html`<${Chip} class="dashed" icon="label" onClick=${onClick}>Categorise<//>`;
  return html`<${Chip} color=${cat.color} icon=${cat.icon} onClick=${onClick}>${cat.name}<//>`;
}

export function Avatar({ name, size }) {
  return html`<span class="avatar" style=${size ? `width:${size}px;height:${size}px` : undefined}>${initials(name)}</span>`;
}

export function Empty({ icon = 'inbox', title, children, action }) {
  return html`<div class="empty">
    <div class="e-icon"><${Icon} name=${icon} /></div>
    <h3>${title}</h3>
    ${children && html`<p>${children}</p>`}
    ${action && html`<div class="mt-8">${action}</div>`}
  </div>`;
}

export function Segmented({ options, value, onChange, block, class: klass, label }) {
  return html`<div class=${cx('seg', block && 'block', klass)} role="tablist" aria-label=${label}>
    ${options.map((o) => html`<button type="button" role="tab" aria-selected=${o.value === value} class=${cx(o.value === value && 'on', o.class)} onClick=${() => onChange(o.value)}>
      ${o.icon && html`<${Icon} name=${o.icon} />`}${o.label}
    </button>`)}
  </div>`;
}

export function Field({ label, hint, error, children, class: klass, htmlFor }) {
  return html`<div class=${cx('field', klass)}>
    ${label && html`<label for=${htmlFor}>${label}</label>`}
    ${children}
    ${error ? html`<span class="error" role="alert">${error}</span>` : hint && html`<span class="hint">${hint}</span>`}
  </div>`;
}

export function Toggle({ checked, onChange, label, id }) {
  return html`<label class="toggle" for=${id}>
    <input id=${id} type="checkbox" checked=${!!checked} onChange=${(e) => onChange(e.currentTarget.checked)} />
    <span class="track"></span>
    ${label && html`<span class="t-label">${label}</span>`}
  </label>`;
}

export function Badge({ tone, icon, children }) {
  return html`<span class=${cx('badge', tone)}>${icon && html`<${Icon} name=${icon} />`}${children}</span>`;
}

export function Spinner() {
  return html`<span class="spinner" role="status" aria-label="Loading"></span>`;
}

export function Modal({ onClose, title, children, footer, size }) {
  const down = useRef(false);
  useEffect(() => {
    const on = (e) => { if (e.key === 'Escape' && onClose) onClose(); };
    window.addEventListener('keydown', on);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', on);
      document.body.style.overflow = prev;
    };
  }, []);
  return createPortal(html`<div class="overlay"
      onMouseDown=${(e) => { down.current = e.target === e.currentTarget; }}
      onClick=${(e) => { if (down.current && e.target === e.currentTarget && onClose) onClose(); }}>
    <div class=${cx('modal', size)} role="dialog" aria-modal="true" aria-label=${title}
      onScroll=${(e) => { if (e.currentTarget.scrollTop) e.currentTarget.scrollTop = 0; }}>
      <div class="modal-head">
        <h2>${title}</h2>
        <${IconButton} icon="close" label="Close" onClick=${onClose} />
      </div>
      <div class="modal-body">${children}</div>
      ${footer && html`<div class="modal-foot">${footer}</div>`}
    </div>
  </div>`, document.body);
}

export function PeriodSwitch() {
  const s = useStore();
  const D = getDerived();
  return html`<div class="period-switch" role="group" aria-label="Budget period">
    <${IconButton} icon="chevron_left" label="Previous period" onClick=${() => setPeriodOffset(s.periodOffset - 1)} />
    <span class="p-label">${periodLabel(D.period)}</span>
    <${IconButton} icon="chevron_right" label="Next period" disabled=${s.periodOffset >= 0} onClick=${() => setPeriodOffset(s.periodOffset + 1)} />
  </div>`;
}

export function Toasts() {
  const s = useStore();
  return html`<div class="toasts" aria-live="polite">
    ${s.toasts.map((t) => html`<div class=${cx('toast', t.tone)} key=${t.id}>
      <${Icon} name=${t.icon || ({ success: 'check_circle', error: 'error', warn: 'warning' }[t.tone] || 'info')} fill />
      <span class="grow">${t.message}</span>
      ${t.action && html`<button onClick=${() => { t.action.onClick(); dismissToast(t.id); }}>${t.action.label}</button>`}
    </div>`)}
  </div>`;
}

export function DialogHost() {
  const s = useStore();
  const d = s.dialog;
  if (!d) return null;
  return html`<${Modal} title=${d.title} size="narrow" onClose=${() => d.resolve(false)}
    footer=${html`
      <${Button} variant="ghost" onClick=${() => d.resolve(false)}>${d.cancelLabel || 'Cancel'}<//>
      <${Button} variant=${d.tone === 'danger' ? 'danger-solid' : 'primary'} onClick=${() => d.resolve(true)}>${d.confirmLabel || 'Confirm'}<//>`}>
    <p class="muted" style="font-size:14px">${d.body}</p>
  <//>`;
}

/** Click-to-copy text with secure-context fallback. */
export function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = async (text) => {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* ignore */ }
  };
  return [copied, copy];
}
