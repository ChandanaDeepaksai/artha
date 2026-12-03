// UI primitives for Artha Trade (dark).
import { html, cx, createPortal, useEffect, useRef, useState } from '../../js/lib/ui.js';
import { useT, dismissToast } from './store.js';
import { MARKETS, fmtUsd } from './core/markets.js';

export function Icon({ name, fill, size, class: k = '', title }) {
  return html`<span class=${cx('ms', fill && 'fill', k)} style=${size ? `font-size:${size}px` : undefined} aria-hidden=${title ? undefined : 'true'} title=${title}>${name}</span>`;
}

export function Mark() {
  return html`<span class="t-mark"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path d="M4 15.5 8.5 11l3 3L17 8.5" stroke="#fff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M14.5 8.5H17v2.5" stroke="#e9cf8f" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
}

export function Button({ variant = 'line', size, icon, loading, block, class: k, children, type = 'button', disabled, ...rest }) {
  return html`<button type=${type} class=${cx('btn', `btn-${variant}`, size && `btn-${size}`, block && 'btn-block', k)} ...${rest} disabled=${!!(loading || disabled)}>
    ${loading ? html`<span class="ms" style="animation:spin .8s linear infinite">progress_activity</span>` : icon && html`<${Icon} name=${icon} />`}${children}
  </button>`;
}

export function Panel({ title, icon, action, children, class: k, pad, style, id }) {
  return html`<section class=${cx('panel', pad && 'pad', k)} style=${style} id=${id}>
    ${(title || action) && html`<div class="panel-head"><h3>${icon && html`<${Icon} name=${icon} />`}${title}</h3>${action}</div>`}
    ${children}
  </section>`;
}

export function Seg({ options, value, onChange, block, class: k }) {
  return html`<div class=${cx('seg', block && 'block', k)} role="tablist">
    ${options.map((o) => html`<button type="button" class=${cx(o.value === value && 'on', o.class)} onClick=${() => onChange(o.value)} role="tab" aria-selected=${o.value === value}>${o.icon && html`<${Icon} name=${o.icon} />`}${o.label}</button>`)}
  </div>`;
}

export function Field({ label, hint, error, children, class: k, htmlFor }) {
  return html`<div class=${cx('field', k)}>${label && html`<label for=${htmlFor}>${label}</label>`}${children}${error ? html`<span class="error" role="alert">${error}</span>` : hint && html`<span class="hint">${hint}</span>`}</div>`;
}

export function Toggle({ checked, onChange, label, id }) {
  return html`<label class="toggle" for=${id}><input id=${id} type="checkbox" checked=${!!checked} onChange=${(e) => onChange(e.currentTarget.checked)} /><span class="tr"></span>${label && html`<span class="tl">${label}</span>`}</label>`;
}

export function Badge({ tone, icon, children }) {
  return html`<span class=${cx('badge', tone)}>${icon && html`<${Icon} name=${icon} />`}${children}</span>`;
}

export function Coin({ asset, size = 26 }) {
  const m = MARKETS[asset];
  return html`<span class="coin" style=${`width:${size}px;height:${size}px;background:${m ? m.color : '#888'};font-size:${Math.round(size * 0.4)}px`}>${asset ? asset.slice(0, asset === 'BTC' ? 1 : 2) : '?'}</span>`;
}

export function Pnl({ value, pct, dp = 2, compact }) {
  const v = Number(value) || 0;
  return html`<span class=${cx('num', v > 0 ? 'up' : v < 0 ? 'down' : 'muted')}>${fmtUsd(v, { sign: true, dp, compact })}${pct != null ? html` <span class="xs">(${pct >= 0 ? '+' : ''}${(pct * 100).toFixed(2)}%)</span>` : ''}</span>`;
}

/** Price that flashes green/red when it changes. */
export function Flash({ value, text, class: k }) {
  const prev = useRef(value);
  const [cls, setCls] = useState('');
  useEffect(() => {
    if (prev.current != null && value != null && value !== prev.current) {
      setCls(value > prev.current ? 'flash-up' : 'flash-down');
      const t = setTimeout(() => setCls(''), 600);
      prev.current = value;
      return () => clearTimeout(t);
    }
    prev.current = value;
    return undefined;
  }, [value]);
  return html`<span class=${cx(k, cls)} key=${cls}>${text}</span>`;
}

export function Empty({ icon = 'inbox', title, children, action }) {
  return html`<div class="empty"><${Icon} name=${icon} /><b>${title}</b>${children && html`<span class="small">${children}</span>`}${action}</div>`;
}

export function Modal({ title, onClose, children, footer, wide }) {
  const down = useRef(false);
  useEffect(() => {
    const on = (e) => { if (e.key === 'Escape') onClose && onClose(); };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  return createPortal(html`<div class="overlay" onMouseDown=${(e) => { down.current = e.target === e.currentTarget; }} onClick=${(e) => { if (down.current && e.target === e.currentTarget) onClose && onClose(); }}>
    <div class=${cx('modal', wide && 'wide')} role="dialog" aria-modal="true" aria-label=${title}
      onScroll=${(e) => { if (e.currentTarget.scrollTop) e.currentTarget.scrollTop = 0; }}>
      <div class="modal-head"><h2>${title}</h2><button class="icon-btn" aria-label="Close" onClick=${onClose}><${Icon} name="close" /></button></div>
      <div class="modal-body">${children}</div>
      ${footer && html`<div class="modal-foot">${footer}</div>`}
    </div></div>`, document.body);
}

export function Toasts() {
  const s = useT();
  return html`<div class="toasts" aria-live="polite">${s.toasts.map((t) => html`<div class=${cx('toast', t.tone)} key=${t.id}>
    <${Icon} name=${t.icon || ({ good: 'check_circle', bad: 'error', warn: 'warning' }[t.tone] || 'info')} fill />
    <span class="grow">${t.message}</span>
    <button class="icon-btn" style="width:24px;height:24px" aria-label="Dismiss" onClick=${() => dismissToast(t.id)}><${Icon} name="close" size=${14} /></button>
  </div>`)}</div>`;
}

export function ConfirmHost() {
  const s = useT();
  const d = s.dialog;
  // The typed confirmation belongs to one dialog: text typed into a cancelled "Type LIVE" box must never
  // pre-fill (and pre-approve) the next one, so it is stored with the dialog it was typed for.
  const [typedFor, setTyped] = useState({ d: null, v: '' });
  if (!d) return null;
  const typed = typedFor.d === d ? typedFor.v : '';
  const ok = !d.requireText || typed.trim().toUpperCase() === d.requireText;
  return html`<${Modal} title=${d.title} onClose=${() => d.resolve(false)} footer=${html`
    <${Button} variant="ghost" onClick=${() => d.resolve(false)}>Cancel<//>
    <${Button} variant=${d.danger ? 'danger' : 'primary'} disabled=${!ok} onClick=${() => d.resolve(true)}>${d.confirmLabel || 'Confirm'}<//>`}>
    <p class="text2" style="font-size:13.5px;white-space:pre-line">${d.body}</p>
    ${d.requireText && html`<div class="field mt-12"><label for="confirm-typed">Type <code>${d.requireText}</code> to confirm</label><input id="confirm-typed" class="input mono" autocomplete="off" spellcheck="false" value=${typed} onInput=${(e) => setTyped({ d, v: e.currentTarget.value })} /></div>`}
  <//>`;
}

export function timeAgo(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
