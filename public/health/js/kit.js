// Artha Health UI kit: Artha's own primitives and charts (same look as the money app) + a few health widgets.
import { html, cx } from '../../js/lib/ui.js';
import {
  Icon, Button, IconButton, Card, CardLink, Field, Toggle, Segmented, Badge, Empty, Modal, Spinner, Chip, Logo, Avatar, Brand, useCopy,
} from '../../js/components/common.js';
import { AreaChart, BarChart, Sparkline, Ring, Heatmap, Donut } from '../../js/components/charts.js';
import { useH, dismissToast } from './store.js';

export {
  Icon, Button, IconButton, Card, CardLink, Field, Toggle, Segmented, Badge, Empty, Modal, Spinner, Chip, Logo, Avatar, Brand, useCopy,
  AreaChart, BarChart, Sparkline, Ring, Heatmap, Donut,
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** '2026-11-30' → '30 Nov' (or 'Mon, 30 Nov' with weekday). */
export function fmtDate(d, { weekday = false, year = false } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(d || ''))) return '';
  const dt = new Date(`${String(d).slice(0, 10)}T12:00:00Z`);
  const s = `${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}${year ? ` ${dt.getUTCFullYear()}` : ''}`;
  return weekday ? `${DAYS[dt.getUTCDay()]}, ${s}` : s;
}
const nf = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
export const fmtNum = (n, dp = 0) => (n == null || !Number.isFinite(Number(n)) ? '—' : new Intl.NumberFormat('en-IN', { maximumFractionDigits: dp, minimumFractionDigits: 0 }).format(Number(n)));
export const fmtKg = (kg, dp = 1) => (kg == null || !Number.isFinite(Number(kg)) ? '—' : `${nf.format(Math.round(Number(kg) * 10 ** dp) / 10 ** dp)} kg`);
export const fmtKcal = (k) => (k == null || !Number.isFinite(Number(k)) ? '—' : `${fmtNum(Math.round(Number(k)))} kcal`);
export const fmtG = (g) => (g == null || !Number.isFinite(Number(g)) ? '—' : `${fmtNum(Math.round(Number(g)))} g`);
export function fmtMin(min) {
  const m = Math.round(Number(min) || 0);
  if (!m) return '—';
  const h = Math.floor(m / 60);
  return h ? `${h} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
}

/** Big number tile: label, value, optional sub line and tone. */
export function Stat({ label, value, sub, icon, tone, class: klass }) {
  return html`<div class=${cx('h-stat', tone, klass)}>
    <div class="row between"><span class="label">${label}</span>${icon && html`<span class="h-stat-icon"><${Icon} name=${icon} /></span>`}</div>
    <div class="h-stat-value num">${value}</div>
    ${sub && html`<div class="h-stat-sub">${sub}</div>`}
  </div>`;
}

/** Progress bar with a value / target label; `min` draws a marker (e.g. the minimum protein). */
export function ProgressBar({ value = 0, target = 0, min = null, color, label, unit = '', state }) {
  const pct = target > 0 ? Math.min(1.25, value / target) : 0;
  const minPct = min && target ? Math.min(1, min / target) : null;
  const st = state || (target > 0 && value > target * 1.1 ? 'over' : value >= target && target > 0 ? 'done' : 'ok');
  return html`<div class="h-progress">
    ${label && html`<div class="row between xs"><span class="muted">${label}</span><b class="num">${fmtNum(value)}${unit} <span class="muted">/ ${fmtNum(target)}${unit}</span></b></div>`}
    <div class=${cx('h-bar', st)}><i style=${`width:${Math.min(100, pct * 100)}%${color ? `;background:${color}` : ''}`}></i>${minPct != null && html`<b class="h-bar-min" style=${`left:${minPct * 100}%`} title="Minimum"></b>`}</div>
  </div>`;
}

/** Calories + protein/carbs/fat bars for a day (or a meal) against targets. */
export function MacroBar({ totals = {}, targets = null, compact = false }) {
  const t = targets || {};
  const p = t.protein && typeof t.protein === 'object' ? t.protein : { target: t.protein };
  return html`<div class=${cx('h-macros', compact && 'compact')}>
    <${ProgressBar} label="Calories" value=${Math.round(totals.kcal || 0)} target=${Math.round(t.kcal || 0)} unit="" color="#c2492a" />
    <${ProgressBar} label="Protein" value=${Math.round(totals.protein || 0)} target=${Math.round(p.target || 0)} min=${p.min ? Math.round(p.min) : null} unit=" g" color="#1a7a63" state=${(totals.protein || 0) >= (p.target || Infinity) ? 'done' : (totals.protein || 0) >= (p.min || Infinity) ? 'ok' : 'low'} />
    ${!compact && html`<${ProgressBar} label="Carbs" value=${Math.round(totals.carbs || 0)} target=${Math.round(t.carbs || 0)} unit=" g" color="#c9952d" />
    <${ProgressBar} label="Fat" value=${Math.round(totals.fat || 0)} target=${Math.round(t.fat || 0)} unit=" g" color="#8667D0" />
    <${ProgressBar} label="Fibre" value=${Math.round(totals.fiber || 0)} target=${Math.round(t.fiber || 0)} unit=" g" color="#3F9B68" />`}
  </div>`;
}

export function Toasts() {
  const s = useH();
  return html`<div class="toasts" aria-live="polite">
    ${s.toasts.map((t) => html`<div class=${cx('toast', t.tone)} key=${t.id}>
      <${Icon} name=${t.icon || ({ success: 'check_circle', error: 'error', warn: 'warning' }[t.tone] || 'info')} fill />
      <span class="grow">${t.message}</span>
      ${t.action && html`<button onClick=${() => { t.action.onClick(); dismissToast(t.id); }}>${t.action.label}</button>`}
    </div>`)}
  </div>`;
}

export function DialogHost() {
  const s = useH();
  const d = s.dialog;
  if (!d) return null;
  return html`<${Modal} title=${d.title} size="narrow" onClose=${() => d.resolve(false)}
    footer=${html`<${Button} variant="ghost" onClick=${() => d.resolve(false)}>${d.cancelLabel || 'Cancel'}<//>
      <${Button} variant=${d.tone === 'danger' ? 'danger-solid' : 'primary'} onClick=${() => d.resolve(true)}>${d.confirmLabel || 'Confirm'}<//>`}>
    <p class="muted" style="font-size:14px">${d.body}</p>
  <//>`;
}
