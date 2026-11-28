// SVG payoff diagram for futures + options combinations.
import { html, useState, useMemo } from '../../../js/lib/ui.js';
import { payoffCurve } from '../core/options.js';
import { fmtUsd } from '../core/markets.js';

export function Payoff({ legs, spot, width = 760, height = 280 }) {
  const [hover, setHover] = useState(null);
  const data = useMemo(() => (legs.length ? payoffCurve(legs, spot * 0.75, spot * 1.25, 180, Date.now()) : []), [JSON.stringify(legs), spot]);
  if (!data.length) return html`<div class="empty"><span class="ms">ssid_chart</span><b>Add legs to see the payoff</b></div>`;
  const pad = { l: 64, r: 14, t: 14, b: 26 };
  const W = width;
  const H = height;
  const vals = data.flatMap((d) => [d.expiry, d.now]).filter((v) => v != null);
  let lo = Math.min(...vals, 0);
  let hi = Math.max(...vals, 0);
  const span = hi - lo || 1;
  lo -= span * 0.08;
  hi += span * 0.08;
  const x = (S) => pad.l + ((S - data[0].S) / (data[data.length - 1].S - data[0].S)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const path = (key) => data.map((d, i) => `${i ? 'L' : 'M'}${x(d.S).toFixed(1)},${y(d[key]).toFixed(1)}`).join('');
  const zero = y(0);
  const areaUp = `M${x(data[0].S)},${zero}` + data.map((d) => `L${x(d.S).toFixed(1)},${y(Math.max(0, d.expiry)).toFixed(1)}`).join('') + `L${x(data[data.length - 1].S)},${zero}Z`;
  const areaDn = `M${x(data[0].S)},${zero}` + data.map((d) => `L${x(d.S).toFixed(1)},${y(Math.min(0, d.expiry)).toFixed(1)}`).join('') + `L${x(data[data.length - 1].S)},${zero}Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + f * (hi - lo));
  const xt = [0, 0.25, 0.5, 0.75, 1].map((f) => data[0].S + f * (data[data.length - 1].S - data[0].S));
  const h = hover != null ? data[hover] : null;
  return html`<div style="position:relative">
    <svg class="svg-chart" viewBox=${`0 0 ${W} ${H}`} width="100%" style="display:block" onPointerLeave=${() => setHover(null)}
      onPointerMove=${(e) => { const r = e.currentTarget.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; const i = Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (data.length - 1)); setHover(Math.max(0, Math.min(data.length - 1, i))); }}>
      ${ticks.map((t) => html`<g><line class="grid" x1=${pad.l} x2=${W - pad.r} y1=${y(t)} y2=${y(t)} /><text x=${pad.l - 8} y=${y(t) + 4} text-anchor="end">${fmtUsd(t, { dp: 0, compact: true })}</text></g>`)}
      ${xt.map((t, i) => html`<text x=${x(t)} y=${H - 6} text-anchor=${i === 0 ? 'start' : i === xt.length - 1 ? 'end' : 'middle'}>${Math.round(t).toLocaleString('en-US')}</text>`)}
      <path d=${areaUp} class="area-up" />
      <path d=${areaDn} class="area-down" />
      <line x1=${pad.l} x2=${W - pad.r} y1=${zero} y2=${zero} class="zero" />
      <line x1=${x(spot)} x2=${x(spot)} y1=${pad.t} y2=${H - pad.b} class="spot" />
      <text x=${x(spot) + 4} y=${pad.t + 10} class="spot-label">spot</text>
      <path d=${path('now')} class="curve-now" />
      <path d=${path('expiry')} class="curve-exp" />
      ${h && html`<g><line x1=${x(h.S)} x2=${x(h.S)} y1=${pad.t} y2=${H - pad.b} class="hover-line" /><circle cx=${x(h.S)} cy=${y(h.expiry)} r="4" class="hover-dot" /></g>`}
    </svg>
    ${h && html`<div class="panel" style=${`position:absolute;top:8px;right:8px;padding:8px 10px;font-size:12px`}>
      <div class="num">Price ${Math.round(h.S).toLocaleString('en-US')}</div>
      <div class="num">At expiry <b class=${h.expiry >= 0 ? 'up' : 'down'}>${fmtUsd(h.expiry, { sign: true })}</b></div>
      ${h.now != null && html`<div class="num">Today <b class=${h.now >= 0 ? 'up' : 'down'}>${fmtUsd(h.now, { sign: true })}</b></div>`}
    </div>`}
    <div class="row gap-16 xs muted mt-8"><span class="row gap-6"><i class="swatch"></i>At expiry</span><span class="row gap-6"><i class="swatch dash"></i>Today (Black-Scholes)</span></div>
  </div>`;
}
