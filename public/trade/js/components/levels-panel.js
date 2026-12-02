// Key levels & volume profile panel for the Terminal: yesterday's high / low / close, the day, week and month opens,
// this week's range, floor pivots and where the volume on screen traded (point of control and the 70% value area),
// each with its distance from the price. The Terminal can draw a subset on the chart ("Show on chart").
import { html, useState, useEffect, useMemo, useWidth } from '../../../js/lib/ui.js';
import { Panel, Icon, Badge, Toggle, Empty } from '../kit.js';
import { fetchCandles, syntheticCandles } from '../market.js';
import { MARKETS, fmtPrice } from '../core/markets.js';
import { keyLevels, volumeProfile, levelList } from '../core/levels.js';

export const LEVELS_ON_CHART_KEY = 'artha.trade.levelsOnChart';
const DAILY_DAYS = 60;
const DAILY_EVERY = 5 * 60000;
const PROFILE_BINS = 24;
const FALLBACK_BARS = 150;
const NEAR_ROWS = 4;

/** 60 daily candles for one market (refreshed every 5 minutes while visible); simulated if Delta can't be reached. */
export function useDailyCandles(asset) {
  const [state, setState] = useState({ asset: null, candles: null, source: null });
  useEffect(() => {
    let alive = true;
    const m = MARKETS[asset];
    if (!m) return undefined;
    const fallback = () => { if (alive) setState((s) => (s.asset === asset && s.source === 'live' ? s : { asset, candles: syntheticCandles(asset, '1d', DAILY_DAYS), source: 'synthetic' })); };
    const load = () => fetchCandles(m.symbol, '1d', DAILY_DAYS)
      .then((c) => { if (!alive) return; if (c.length) setState({ asset, candles: c, source: 'live' }); else fallback(); })
      .catch(fallback);
    load();
    const t = setInterval(() => { if (typeof document === 'undefined' || document.visibilityState === 'visible') load(); }, DAILY_EVERY);
    return () => { alive = false; clearInterval(t); };
  }, [asset]);
  return state.asset === asset ? state : { asset, candles: null, source: null };
}

/** The candles on screen: `view` = { from, to } logical indexes reported by the chart (last 150 until it reports). */
export function visibleCandles(candles, view) {
  if (!candles || !candles.length) return [];
  if (!view) return candles.slice(-FALLBACK_BARS);
  const from = Math.max(0, Math.floor(view.from));
  const to = Math.min(candles.length - 1, Math.ceil(view.to));
  return to - from >= 1 ? candles.slice(from, to + 1) : candles.slice(-FALLBACK_BARS);
}

/** Key levels from daily candles plus a volume profile of the candles on screen, as one sorted list. */
export function useKeyLevels(asset, candles, view, price) {
  const daily = useDailyCandles(asset);
  const m = MARKETS[asset];
  const kl = useMemo(() => (daily.candles ? keyLevels(daily.candles, { price }) : null), [daily.candles, price]);
  const shown = useMemo(() => visibleCandles(candles, view), [candles, view && view.from, view && view.to]);
  const vp = useMemo(() => (shown.length >= 2 ? volumeProfile(shown, { bins: PROFILE_BINS }) : null), [shown]);
  const lv = levelList(kl, vp, price, { eps: m ? m.tick / 2 : 0 });
  return { asset, kl, vp, ...lv, bars: shown.length, source: daily.source, loading: !daily.candles };
}

const fmtDist = (d) => (d == null ? '' : `${d > 0 ? '+' : d < 0 ? '\u2212' : ''}${Math.abs(d).toFixed(2)}%`);

function LevelRow({ l, P }) {
  return html`<div class=${`kl-row g-${l.group}`} title=${`${l.name} · ${P(l.price)}`}>
    <i class="kl-dot"></i><b class="kl-lab">${l.label}</b> <span class="kl-name">${l.name}</span>
    <span class="kl-px num">${P(l.price)}</span> <span class="kl-dist num">${fmtDist(l.dist)}</span>
  </div>`;
}

function Near({ title, l, P, icon }) {
  return html`<div class="kl-near-cell">
    <span class="label"><${Icon} name=${icon} />${title}</span>${' '}
    ${l ? html`<b title=${l.name}>${l.label}</b> <span class="num">${P(l.price)} <em>${fmtDist(l.dist)}</em></span>` : html`<span class="xs faint">none</span>`}
  </div>`;
}

/** Horizontal volume-by-price bars with the POC, value area and the current price marked. */
function Profile({ vp, price, P }) {
  const [ref, w] = useWidth(300);
  const H = 156;
  if (!vp || vp.poc == null || !(vp.hi > vp.lo)) return html`<div class="vp-box" ref=${ref}><p class="xs muted">Not enough volume on screen yet.</p></div>`;
  const padY = 6;
  const labelW = Math.min(118, Math.max(92, w * 0.36));
  const plotW = Math.max(40, w - labelW - 6);
  const maxVol = Math.max(...vp.bins.map((b) => b.vol)) || 1;
  const y = (p) => padY + ((vp.hi - p) / (vp.hi - vp.lo)) * (H - 2 * padY);
  const marks = [
    { k: 'va', label: 'VAH', p: vp.vah },
    { k: 'poc', label: 'POC', p: vp.poc },
    { k: 'va', label: 'VAL', p: vp.val },
  ];
  const inRange = price > 0 && price >= vp.lo && price <= vp.hi;
  if (inRange) marks.push({ k: 'now', label: 'Now', p: price });
  const placed = marks.map((m) => ({ ...m, y: y(m.p), ly: y(m.p) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < placed.length; i++) if (placed[i].ly - placed[i - 1].ly < 12) placed[i].ly = placed[i - 1].ly + 12;
  const over = placed.length ? placed[placed.length - 1].ly - (H - 5) : 0;
  if (over > 0) for (const m of placed) m.ly -= over;
  for (const m of placed) m.ly = Math.max(9, m.ly);
  return html`<div class="vp-box" ref=${ref}>
    <svg class="vp-svg" width=${w} height=${H} viewBox=${`0 0 ${w} ${H}`} role="img" aria-label=${`Volume profile: point of control ${P(vp.poc)}, value area ${P(vp.val)} to ${P(vp.vah)}`}>
      ${vp.bins.map((b, i) => {
        const y1 = y(b.hi);
        const y2 = y(b.lo);
        const cls = i === vp.pocIndex ? 'poc' : i >= vp.vaLow && i <= vp.vaHigh ? 'va' : 'out';
        return html`<rect class=${cls} x="0" y=${(y1 + 0.5).toFixed(1)} width=${Math.max(1.5, (b.vol / maxVol) * plotW).toFixed(1)} height=${Math.max(1, y2 - y1 - 1).toFixed(1)} rx="1.5"><title>${P(b.lo)} – ${P(b.hi)}: ${Math.round((b.vol / vp.total) * 1000) / 10}% of volume</title></rect>`;
      })}
      ${placed.map((m) => html`<g class=${`vp-mark ${m.k}`}>
        <line x1="0" x2=${plotW + 2} y1=${m.y.toFixed(1)} y2=${m.y.toFixed(1)} />
        <path d=${`M${plotW + 3} ${m.y.toFixed(1)} L${plotW + 8} ${m.ly.toFixed(1)}`} />
        <text x=${plotW + 10} y=${(m.ly + 3.5).toFixed(1)}>${m.label} ${P(m.p)}</text>
      </g>`)}
    </svg>
  </div>`;
}

/** The panel. `data` comes from useKeyLevels; onChart / setOnChart drive the chart overlay. */
export function KeyLevelsPanel({ asset, data, price, resolution, onChart, setOnChart }) {
  const [all, setAll] = useState(false);
  const P = (v) => fmtPrice(asset, v);
  const action = html`<div class="row gap-8 kl-actions">
    ${data.source === 'synthetic' ? html`<${Badge} tone="amber" icon="cloud_off">Simulated<//>` : ''}
    <span title="Draw PDH, PDL, P, R1, S1, POC, VAH, VAL and the weekly open on the chart as dashed lines"><${Toggle} id="kl-on-chart" checked=${onChart} onChange=${setOnChart} label="Show on chart" /></span>
  </div>`;
  if (data.loading && !data.vp) {
    return html`<${Panel} title="Key levels" icon="straighten" action=${action} class="kl"><${Empty} icon="hourglass_top" title="Finding key levels…">Yesterday's range, pivots and where volume traded.<//><//>`;
  }
  const { list, above, below } = data;
  const px = price > 0 ? price : null;
  const ups = px ? list.filter((l) => l.price >= px) : list;
  const downs = px ? list.filter((l) => l.price < px) : [];
  const shownUp = all ? ups : ups.slice(-NEAR_ROWS);
  const shownDown = all ? downs : downs.slice(0, NEAR_ROWS);
  const hidden = list.length - shownUp.length - shownDown.length;
  const vp = data.vp;
  return html`<${Panel} title="Key levels" icon="straighten" action=${action} class="kl">
    <div class="panel-body kl-body">
      <div class="kl-near">
        <${Near} title="Next above" l=${above} P=${P} icon="north_east" />
        <${Near} title="Next below" l=${below} P=${P} icon="south_east" />
      </div>
      <div class="kl-list" role="list">
        ${shownUp.map((l) => html`<${LevelRow} l=${l} P=${P} key=${l.label} />`)}
        ${px ? html`<div class="kl-now"><span>Price now</span> <b class="num">${P(px)}</b></div>` : ''}
        ${shownDown.map((l) => html`<${LevelRow} l=${l} P=${P} key=${l.label} />`)}
        ${!list.length ? html`<p class="xs muted">No daily history yet.</p>` : ''}
      </div>
      ${hidden > 0 || all ? html`<button type="button" class="btn btn-ghost btn-xs kl-more" onClick=${() => setAll(!all)} aria-expanded=${all}><${Icon} name=${all ? 'expand_less' : 'expand_more'} />${all ? 'Show nearest only' : `Show all ${list.length} levels`}</button>` : ''}
      <div class="vp">
        <div class="vp-head" title="How much volume traded at each price across the candles currently on the chart (zoom or scroll the chart to change the range). Each candle's volume is spread evenly across its high–low range.">
          <span class="label"><${Icon} name="bar_chart" />Volume profile</span>
          <span class="xs muted">${data.bars} candles on screen${resolution ? ` · ${resolution}` : ''}</span>
        </div>
        <${Profile} vp=${vp} price=${px} P=${P} />
        ${vp && vp.poc != null ? html`<p class="xs muted vp-foot">Most traded near <b class="num">${P(vp.poc)}</b> (POC). 70% of the volume traded between <b class="num">${P(vp.val)}</b> and <b class="num">${P(vp.vah)}</b> — the value area.${px && (px > vp.hi || px < vp.lo) ? ` Price is ${px > vp.hi ? 'above' : 'below'} the range on screen.` : ''}</p>` : ''}
      </div>
      <p class="xs faint kl-note">Days are UTC like Delta; weeks start Monday. Pivots use yesterday's high, low and close. Levels are reference points where price often reacts — not signals.</p>
    </div>
  <//>`;
}
