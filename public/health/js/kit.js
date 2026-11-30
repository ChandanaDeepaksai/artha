// Shared Health UI primitives & formatters.
import { html } from '../../js/lib/ui.js';
import { Card, Icon, Button, Badge, Modal } from '../../js/components/common.js';
import { Ring } from '../../js/components/charts.js';

export { Card, Icon, Button, Badge, Modal, Ring };

export const fmt = {
  num: (n, d = 0) => (n == null || Number.isNaN(Number(n)) ? '—' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: d })),
  kcal: (n) => `${fmt.num(n)} kcal`,
  g: (n) => `${fmt.num(n, 1)} g`,
  kg: (n) => `${fmt.num(n, 1)} kg`,
  ml: (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)} L` : `${fmt.num(n)} ml`),
};

export function Stat({ label, value, sub, icon, tint = 'var(--brand-tint)', color = 'var(--brand)' }) {
  return html`<${Card} class="hl-stat">
    <div class="row between">
      <span class="label">${label}</span>
      ${icon && html`<span class="stat-icon" style=${`background:${tint};color:${color}`}><${Icon} name=${icon} /></span>`}
    </div>
    <div class="hl-stat-val num">${value}</div>
    ${sub && html`<div class="muted xs">${sub}</div>`}
  <//>`;
}

export function ProgressBar({ value = 0, max = 100, minMarker = null, color = 'var(--brand)', height = 8 }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const minPct = minMarker != null && max > 0 ? Math.min(100, Math.max(0, (minMarker / max) * 100)) : null;
  return html`<div class="hl-bar" style=${`height:${height}px`}>
    <div class="hl-bar-fill" style=${`width:${pct}%;background:${color}`}></div>
    ${minPct != null && html`<div class="hl-bar-min" style=${`left:${minPct}%`} title=${`Minimum: ${minMarker}`}></div>`}
  </div>`;
}

export function MacroBar({ p = 0, c = 0, f = 0 }) {
  const tot = Math.max(1, p * 4 + c * 4 + f * 9);
  return html`<div class="hl-macro-bar">
    <span style=${`width:${(p * 400) / tot}%;background:#0e5a4a`} title=${`Protein ${p}g`}></span>
    <span style=${`width:${(c * 400) / tot}%;background:#b88a2e`} title=${`Carbs ${c}g`}></span>
    <span style=${`width:${(f * 900) / tot}%;background:#3460a8`} title=${`Fat ${f}g`}></span>
  </div>`;
}

export function RingChart({ value = 0, max = 100, size = 96, color = 'var(--brand)', label, sub }) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return html`<div class="hl-ring-wrap">
    <${Ring} value=${ratio} size=${size} thickness=${9} color=${color}>
      <span class="v num">${fmt.num(value)}</span>
      ${sub && html`<span class="l">${sub}</span>`}
    <//>
    ${label && html`<div class="hl-ring-lbl">${label}</div>`}
  </div>`;
}
