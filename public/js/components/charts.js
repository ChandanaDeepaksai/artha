// Hand-crafted SVG charts (no dependencies): area/line, donut, bars, sparkline, ring, heatmap.
import { html, useState, useWidth, useMemo, cx } from '../lib/ui.js';
import { money } from '../lib/format.js';
import { startOfWeek, eachDay, addDays, fmtDayName } from '../lib/dates.js';

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  const step = n <= 1 ? 1 : n <= 1.5 ? 1.5 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 3 ? 3 : n <= 4 ? 4 : n <= 5 ? 5 : n <= 6 ? 6 : n <= 8 ? 8 : 10;
  return step * p;
}

/** Fritsch–Carlson monotone cubic interpolation → SVG path. */
export function monotonePath(pts) {
  const n = pts.length;
  if (!n) return '';
  if (n === 1) return `M${pts[0][0]},${pts[0][1]}`;
  const dx = [];
  const m = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1][0] - pts[i][0] || 1e-6;
    m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i];
  }
  const t = new Array(n);
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) t[i] = 0;
    else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      t[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);
    }
  }
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${(pts[i][0] + h).toFixed(1)},${(pts[i][1] + h * t[i]).toFixed(1)},${(pts[i + 1][0] - h).toFixed(1)},${(pts[i + 1][1] - h * t[i + 1]).toFixed(1)},${pts[i + 1][0].toFixed(1)},${pts[i + 1][1].toFixed(1)}`;
  }
  return d;
}

let gid = 0;

/**
 * series: [{ name, color, values: (number|null)[], dashed?, area? }]
 * labels: x labels (same length as values)
 */
export function AreaChart({ series, labels, height = 220, format = (v) => money(v, { compact: true }), tipTitle, refLine, xTicks = 6, fmtTip = (v) => money(v), autoMin = false }) {
  const [ref, width] = useWidth(640);
  const [hover, setHover] = useState(null);
  const id = useMemo(() => `g${++gid}`, []);
  const n = labels.length;
  const padL = 48;
  const padR = 10;
  const padT = 12;
  const padB = 26;
  const w = Math.max(width, 200);
  const innerW = w - padL - padR;
  const innerH = height - padT - padB;
  const all = series.flatMap((s) => s.values.filter((v) => v != null));
  if (refLine) all.push(refLine.value);
  const rawMax = Math.max(...all, 0);
  const rawMin = Math.min(...all, 0);
  let minY = 0;
  let maxY = niceMax(rawMax * 1.08);
  if (autoMin && all.length) {
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    const pad = (hi - lo || hi * 0.1 || 1) * 0.35;
    const step = niceMax((hi - lo + 2 * pad) / 4);
    minY = Math.max(0, Math.floor((lo - pad) / step) * step);
    maxY = minY + step * 4;
    if (maxY < hi) maxY = minY + step * 5;
  } else if (rawMin < 0) {
    minY = -niceMax(-rawMin * 1.08);
  }
  const x = (i) => padL + (n <= 1 ? innerW / 2 : (i * innerW) / (n - 1));
  const y = (v) => padT + innerH - ((v - minY) / (maxY - minY)) * innerH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => minY + f * (maxY - minY));
  const base = y(Math.max(minY, 0));
  const step = Math.max(1, Math.ceil(n / xTicks));

  const paths = series.map((s, si) => {
    const pts = [];
    s.values.forEach((v, i) => { if (v != null) pts.push([x(i), y(v)]); });
    const line = monotonePath(pts);
    const area = s.area && pts.length > 1 ? `${line}L${pts[pts.length - 1][0].toFixed(1)},${base}L${pts[0][0].toFixed(1)},${base}Z` : null;
    return { s, si, line, area, last: pts[pts.length - 1] };
  });

  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * w;
    const i = Math.round(((mx - padL) / innerW) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  return html`<div class="chart" ref=${ref}>
    <svg width=${w} height=${height} viewBox=${`0 0 ${w} ${height}`} role="img" aria-label="Chart">
      <defs>
        ${series.map((s, si) => html`<linearGradient id=${`${id}-${si}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color=${s.color} stop-opacity="0.22" />
          <stop offset="100%" stop-color=${s.color} stop-opacity="0" />
        </linearGradient>`)}
      </defs>
      ${ticks.map((t) => html`<g>
        <line class="grid-line" x1=${padL} x2=${w - padR} y1=${y(t)} y2=${y(t)} />
        <text class="axis" x=${padL - 10} y=${y(t) + 4} text-anchor="end">${format(t)}</text>
      </g>`)}
      ${labels.map((l, i) => (i % step === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= step / 2) && html`<text class="axis" x=${x(i)} y=${height - 6} text-anchor="middle">${l}</text>`)}
      ${refLine && html`<g>
        <line x1=${padL} x2=${w - padR} y1=${y(refLine.value)} y2=${y(refLine.value)} stroke=${refLine.color || '#b0730f'} stroke-width="1.25" stroke-dasharray="5 5" opacity="0.8" />
        <text x=${w - padR} y=${y(refLine.value) - 6} text-anchor="end" style=${`font-size:11px;font-weight:600;fill:${refLine.color || '#b0730f'}`}>${refLine.label}</text>
      </g>`}
      ${paths.map((p) => p.area && html`<path d=${p.area} fill=${`url(#${id}-${p.si})`} />`)}
      ${paths.map((p) => html`<path d=${p.line} fill="none" stroke=${p.s.color} stroke-width=${p.s.dashed ? 1.6 : 2.4} stroke-dasharray=${p.s.dashed ? '4 5' : undefined} stroke-linecap="round" stroke-linejoin="round" opacity=${p.s.dashed ? 0.75 : 1} />`)}
      ${paths.map((p) => !p.s.dashed && p.last && hover == null && html`<g>
        <circle cx=${p.last[0]} cy=${p.last[1]} r="7" fill=${p.s.color} opacity="0.15" />
        <circle cx=${p.last[0]} cy=${p.last[1]} r="3.5" fill="#fff" stroke=${p.s.color} stroke-width="2" />
      </g>`)}
      ${hover != null && html`<g>
        <line class="hover-line" x1=${x(hover)} x2=${x(hover)} y1=${padT} y2=${padT + innerH} />
        ${series.map((s) => s.values[hover] != null && html`<circle cx=${x(hover)} cy=${y(s.values[hover])} r="4" fill="#fff" stroke=${s.color} stroke-width="2" />`)}
      </g>`}
      <rect x=${padL} y="0" width=${innerW} height=${height} fill="transparent" style="cursor:crosshair"
        onPointerMove=${onMove} onPointerDown=${onMove} onPointerLeave=${() => setHover(null)} />
    </svg>
    ${hover != null && html`<div class="chart-tip" style=${`left:${(x(hover) / w) * 100}%;top:${Math.min(...series.map((s) => (s.values[hover] != null ? y(s.values[hover]) : padT + innerH)))}px`}>
      <div class="tt">${tipTitle ? tipTitle(hover) : labels[hover]}</div>
      ${series.map((s) => s.values[hover] != null && html`<div class="tr"><span><i style=${`background:${s.color}`}></i> ${s.name}</span><b>${fmtTip(s.values[hover])}</b></div>`)}
    </div>`}
  </div>`;
}

/** data: [{ label, value, color }] */
export function Donut({ data, size = 176, thickness = 20, center, active, onHover }) {
  const r = (size - thickness) / 2 - 2;
  const C = 2 * Math.PI * r;
  const total = data.reduce((a, d) => a + Math.max(0, d.value), 0) || 1;
  const gap = data.length > 1 ? 3 : 0;
  let acc = 0;
  return html`<div class="ring-wrap" style=${`width:${size}px;height:${size}px`}>
    <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} style="transform:rotate(-90deg)" role="img" aria-label="Breakdown chart">
      <circle cx=${size / 2} cy=${size / 2} r=${r} fill="none" stroke="#f0eee8" stroke-width=${thickness} />
      ${data.map((d, i) => {
        const len = (Math.max(0, d.value) / total) * C;
        const seg = Math.max(0.5, len - gap);
        const el = html`<circle key=${i} cx=${size / 2} cy=${size / 2} r=${r} fill="none" stroke=${d.color}
          stroke-width=${active === i ? thickness + 6 : thickness} stroke-dasharray=${`${seg} ${C - seg}`} stroke-dashoffset=${-acc}
          style="transition:stroke-width .2s ease;cursor:pointer" onMouseEnter=${() => onHover && onHover(i)} onMouseLeave=${() => onHover && onHover(null)} />`;
        acc += len;
        return el;
      })}
    </svg>
    ${center && html`<div class="donut-center"><span class="l">${center.label}</span><span class="v num">${center.value}</span>${center.sub && html`<span class="xs muted">${center.sub}</span>`}</div>`}
  </div>`;
}

/** groups: [{ label, values: [{ name, value, color }] }] */
export function BarChart({ groups, height = 220, format = (v) => money(v, { compact: true }), highlight }) {
  const [ref, width] = useWidth(640);
  const [hover, setHover] = useState(null);
  const padL = 48;
  const padR = 8;
  const padT = 12;
  const padB = 26;
  const w = Math.max(width, 220);
  const innerW = w - padL - padR;
  const innerH = height - padT - padB;
  const maxY = niceMax(Math.max(...groups.flatMap((g) => g.values.map((v) => v.value)), 0) * 1.08);
  const y = (v) => padT + innerH - (Math.max(0, v) / maxY) * innerH;
  const gw = innerW / Math.max(1, groups.length);
  const k = groups[0] ? groups[0].values.length : 1;
  const bw = Math.min(22, (gw * 0.62) / k);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxY);
  const roundTop = (x0, y0, bwid, h) => {
    const rr = Math.min(6, bwid / 2, h);
    if (h <= 0.5) return '';
    return `M${x0},${y0 + h}V${y0 + rr}Q${x0},${y0} ${x0 + rr},${y0}H${x0 + bwid - rr}Q${x0 + bwid},${y0} ${x0 + bwid},${y0 + rr}V${y0 + h}Z`;
  };
  return html`<div class="chart" ref=${ref}>
    <svg width=${w} height=${height} viewBox=${`0 0 ${w} ${height}`} role="img" aria-label="Bar chart">
      ${ticks.map((t) => html`<g><line class="grid-line" x1=${padL} x2=${w - padR} y1=${y(t)} y2=${y(t)} /><text class="axis" x=${padL - 10} y=${y(t) + 4} text-anchor="end">${format(t)}</text></g>`)}
      ${groups.map((g, gi) => {
        const cx0 = padL + gi * gw + gw / 2;
        const start = cx0 - (bw * k + (k - 1) * 4) / 2;
        const dim = hover != null && hover !== gi;
        return html`<g opacity=${dim ? 0.45 : 1} style="transition:opacity .15s">
          ${hover === gi && html`<rect x=${padL + gi * gw + 2} y=${padT} width=${gw - 4} height=${innerH} rx="10" fill="#f4f2ec" />`}
          ${g.values.map((v, vi) => html`<path d=${roundTop(start + vi * (bw + 4), y(v.value), bw, y(0) - y(v.value))} fill=${v.color} opacity=${highlight != null && highlight !== gi ? 0.55 : 1} />`)}
          <text class="axis" x=${cx0} y=${height - 6} text-anchor="middle" style=${highlight === gi ? 'font-weight:700;fill:#3a3f47' : undefined}>${g.label}</text>
          <rect x=${padL + gi * gw} y="0" width=${gw} height=${height} fill="transparent" onPointerEnter=${() => setHover(gi)} onPointerDown=${() => setHover(gi)} onPointerLeave=${() => setHover(null)} />
        </g>`;
      })}
    </svg>
    ${hover != null && groups[hover] && html`<div class="chart-tip" style=${`left:${((padL + hover * gw + gw / 2) / w) * 100}%;top:${Math.min(...groups[hover].values.map((v) => y(v.value)))}px`}>
      <div class="tt">${groups[hover].title || groups[hover].label}</div>
      ${groups[hover].values.map((v) => html`<div class="tr"><span><i style=${`background:${v.color}`}></i> ${v.name}</span><b>${money(v.value)}</b></div>`)}
      ${groups[hover].extra && html`<div class="tr" style="margin-top:4px;color:#6a707a"><span>${groups[hover].extra[0]}</span><b>${groups[hover].extra[1]}</b></div>`}
    </div>`}
  </div>`;
}

export function Sparkline({ values, color = '#1a7a63', height = 40, area = true, strokeWidth = 2 }) {
  const [ref, width] = useWidth(160);
  const id = useMemo(() => `s${++gid}`, []);
  const pts0 = values.filter((v) => v != null);
  if (pts0.length < 2) return html`<div ref=${ref} style=${`height:${height}px`}></div>`;
  const max = Math.max(...pts0);
  const min = Math.min(...pts0);
  const span = max - min || 1;
  const w = Math.max(width, 40);
  const pts = pts0.map((v, i) => [(i / (pts0.length - 1)) * (w - 4) + 2, height - 4 - ((v - min) / span) * (height - 8)]);
  const line = monotonePath(pts);
  return html`<div ref=${ref} class="chart"><svg width=${w} height=${height} viewBox=${`0 0 ${w} ${height}`} aria-hidden="true">
    <defs><linearGradient id=${id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color=${color} stop-opacity="0.25" /><stop offset="100%" stop-color=${color} stop-opacity="0" /></linearGradient></defs>
    ${area && html`<path d=${`${line}L${pts[pts.length - 1][0]},${height}L${pts[0][0]},${height}Z`} fill=${`url(#${id})`} />`}
    <path d=${line} fill="none" stroke=${color} stroke-width=${strokeWidth} stroke-linecap="round" stroke-linejoin="round" />
    <circle cx=${pts[pts.length - 1][0]} cy=${pts[pts.length - 1][1]} r="2.8" fill=${color} />
  </svg></div>`;
}

export function Ring({ value = 0, size = 132, thickness = 12, color = '#1a7a63', track = '#eeece6', children }) {
  const r = (size - thickness) / 2;
  const C = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  return html`<div class="ring-wrap" style=${`width:${size}px;height:${size}px`}>
    <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} style="transform:rotate(-90deg)" aria-hidden="true">
      <circle cx=${size / 2} cy=${size / 2} r=${r} fill="none" stroke=${track} stroke-width=${thickness} />
      ${v > 0 && html`<circle cx=${size / 2} cy=${size / 2} r=${r} fill="none" stroke=${color} stroke-width=${thickness} stroke-linecap="round"
        stroke-dasharray=${`${C * v} ${C}`} style="transition:stroke-dasharray .8s cubic-bezier(.2,.7,.2,1)" />`}
    </svg>
    <div class="ring-center">${children}</div>
  </div>`;
}

/** Calendar heatmap of daily spend (weeks as columns, Mon→Sun rows). */
export function Heatmap({ start, end, values, today, format = (v) => money(v) }) {
  const first = startOfWeek(start);
  const days = eachDay(first, end);
  while (days.length % 7) days.push(addDays(days[days.length - 1], 1));
  const nonZero = [...values.values()].filter((v) => v > 0).sort((a, b) => a - b);
  const q = (p) => nonZero[Math.min(nonZero.length - 1, Math.floor(p * nonZero.length))] || 0;
  const t1 = q(0.3);
  const t2 = q(0.6);
  const t3 = q(0.85);
  const level = (v) => (v <= 0 ? '' : v <= t1 ? 'l1' : v <= t2 ? 'l2' : v <= t3 ? 'l3' : 'l4');
  return html`<div class="heat-wrap">
    <div class="heat-days"><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span>Sun</span></div>
    <div class="heat" style=${`grid-template-columns:repeat(${days.length / 7}, minmax(14px, 34px))`}>
      ${days.map((d) => {
        const v = values.get(d) || 0;
        const pad = d < start || d > end;
        const future = d > today;
        return html`<span class=${cx('cell', pad ? 'pad' : future ? 'future' : level(v), d === today && 'today')}
          title=${pad ? '' : `${fmtDayName(d)} — ${future ? 'upcoming' : v ? format(v) : 'No spend'}`}></span>`;
      })}
    </div>
  </div>`;
}
