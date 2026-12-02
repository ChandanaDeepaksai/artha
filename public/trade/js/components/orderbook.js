// Order book & trades panel for the Terminal: Delta's live book (best prices, spread, the balance of resting buy vs
// sell orders near the price and the biggest orders waiting) and the tape with aggressive buying vs selling.
// Data comes from depth-feed.js (polled while visible; simulated when Delta can't be reached).
import { html, useState, useEffect, useMemo } from '../../../js/lib/ui.js';
import { Panel, Seg, Badge, Empty } from '../kit.js';
import { prices } from '../store.js';
import { MARKETS } from '../core/markets.js';
import { mergeBook, bookStats, ladder, aggressorFlow, fmtCompactUsd, tickDecimals } from '../core/depth.js';
import { createDepthFeed } from '../depth-feed.js';

const ROWS = 10;
const TAPE = 15;
const TABS = [{ value: 'book', label: 'Book' }, { value: 'trades', label: 'Trades' }];

/** The live depth snapshot for one market while mounted (null until the first poll lands). */
export function useDepth(asset) {
  const [snap, setSnap] = useState(null);
  useEffect(() => {
    setSnap(null);
    const m = MARKETS[asset];
    if (!m) return undefined;
    const feed = createDepthFeed({ asset, symbol: m.symbol, contractValue: m.contractValue, tick: m.tick, getMark: () => prices()[asset], onUpdate: setSnap });
    return () => feed.stop();
  }, [asset]);
  return snap && snap.asset === asset ? snap : null;
}

/** A book price with every tick visible (SOL quotes 0.0001 steps although its chart shows cents). */
export function bookPx(asset, p) {
  const n = Number(p);
  if (p == null || !Number.isFinite(n)) return '\u2014';
  const m = MARKETS[asset];
  const dp = Math.max(m ? m.dp : 2, tickDecimals(m ? m.tick : 0.01));
  return n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

const hms = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
const span = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
const pct = (x) => Math.round(x * 100);

/** Compact read for the AI assistant. */
function readout(st, f1, f5, simulated) {
  const w = (x) => (x ? { price: x.price, usd: Math.round(x.usd) } : null);
  const f = (x) => ({ buy: Math.round(x.buy), sell: Math.round(x.sell), net: Math.round(x.net), partial: x.partial || undefined });
  return {
    mid: st.mid, spread: st.spread, spreadBps: Math.round(st.spreadBps * 100) / 100,
    buyersPct: pct(st.buyPct), balanceBandPct: Math.round(Math.min(st.band, st.reach) * 10000) / 100,
    bidWall: w(st.walls.bid), askWall: w(st.walls.ask), takerFlow1m: f(f1), takerFlow5m: f(f5), simulated: !!simulated,
  };
}

function FlowLine({ label, f, hint }) {
  const tone = f.net > 0 ? 'up' : f.net < 0 ? 'down' : 'muted';
  return html`<div class="ob-flow-row" title=${hint}>
    <span class="label">${label}</span>${' '}
    <span class="ob-flow-v num">${f.approx ? '\u2248 ' : ''}Buy ${fmtCompactUsd(f.buy)} vs sell ${fmtCompactUsd(f.sell)} \u2192 <b class=${tone}>${fmtCompactUsd(f.net, { sign: true })}</b></span>
    ${f.partial ? html` <span class="ob-flow-note">${span(f.covered)} so far</span>` : ''}
  </div>`;
}

function Ladder({ asset, lad, st, onPick }) {
  const P = (v) => bookPx(asset, v);
  const wallBid = st.walls.bid && st.walls.bid.price;
  const wallAsk = st.walls.ask && st.walls.ask.price;
  const row = (r, side) => {
    const body = html`<span class="p">${P(r.price)}</span> <span>${fmtCompactUsd(r.usd)}</span> <span>${fmtCompactUsd(r.cum)}</span>`;
    const cls = `ob-row ${side}${r.price === (side === 'ask' ? wallAsk : wallBid) ? ' wall' : ''}`;
    const style = `--w:${r.pct.toFixed(1)}%`;
    return onPick
      ? html`<button type="button" class=${cls} style=${style} key=${`${side}${r.price}`} onClick=${() => onPick(r.price)} title=${`Use ${P(r.price)} as your limit price`}>${body}</button>`
      : html`<div class=${cls} style=${style} key=${`${side}${r.price}`}>${body}</div>`;
  };
  return html`<div class="ob-ladder">
    <div class="ob-cols" title="Sizes are in US dollars (contracts × contract size × price); Total adds up the levels from the best price outwards"><span>Price</span><span>Size</span><span>Total</span></div>
    <div class="ob-side asks">${lad.asks.map((r) => row(r, 'ask'))}</div>
    <div class="ob-mid">
      <b class="num" title="Mid price: halfway between the best bid and the best ask">${P(st.mid)}</b>${' '}
      <span class="xs muted" title="Gap between the best ask (cheapest seller) and the best bid (highest buyer); bps = hundredths of a percent">Spread <b class="num">${P(st.spread)}</b> · ${st.spreadBps < 10 ? st.spreadBps.toFixed(2) : st.spreadBps.toFixed(1)} bps</span>
    </div>
    <div class="ob-side bids">${lad.bids.map((r) => row(r, 'bid'))}</div>
  </div>`;
}

function Walls({ asset, st }) {
  const P = (v) => bookPx(asset, v);
  const band = st.wallsComplete ? `${(st.wallBand * 100).toFixed(0)}%` : `${(st.reach * 100).toFixed(2)}%`;
  const cell = (w, side) => {
    const orders = side === 'bid' ? 'buy' : 'sell';
    const share = w && w.share != null ? Math.round(w.share * 100) : null;
    const tip = w
      ? `The largest resting ${orders} order level within ${band} of the price${share != null ? ` \u2014 ${share}% of all the ${orders} orders in that range` : ''}. Big levels can slow the price down, or get pulled before it arrives.`
      : `No resting ${orders} orders within ${band} of the price`;
    return html`<div class=${`ob-wall ${side}`} title=${tip}>
      <span class="label">${side === 'bid' ? 'Bid wall' : 'Ask wall'}</span>${' '}
      ${w ? html`<b class="num">${P(w.price)}</b> <span class="xs muted num">${fmtCompactUsd(w.usd)}${share != null ? ` \u00b7 ${share}% of ${side === 'bid' ? 'bids' : 'asks'}` : ''}</span>` : html`<span class="xs faint">none within ${band}</span>`}
    </div>`;
  };
  return html`<div class="ob-walls">${cell(st.walls.bid, 'bid')}${cell(st.walls.ask, 'ask')}</div>`;
}

function Tape({ asset, trades }) {
  const P = (v) => bookPx(asset, v);
  const rows = trades.slice(0, TAPE);
  if (!rows.length) return html`<p class="xs muted ob-empty">No trades yet — they appear here as they print.</p>`;
  const sizes = rows.map((t) => t.usd).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)] || 0;
  const seen = new Map();
  const keyOf = (t) => { const k = `${t.ts}|${t.price}|${t.size}|${t.side}`; const n = (seen.get(k) || 0) + 1; seen.set(k, n); return `${k}#${n}`; };
  return html`<div class="ob-tape">
    <div class="ob-cols" title="Green = an aggressive buyer lifted the ask; red = an aggressive seller hit the bid. Sizes in US dollars."><span>Price</span><span>Size</span><span>Time</span></div>
    ${rows.map((t) => html`<div class=${`ob-trade ${t.side || ''}${t.usd >= 10000 && t.usd >= median * 5 ? ' big' : ''}`} key=${keyOf(t)}>
      <span class="p">${P(t.price)}</span> <span>${fmtCompactUsd(t.usd)}</span> <span class="t">${hms(t.ts)}</span>
    </div>`)}
  </div>`;
}

/** Order book & trades. onPick(price) prefills the ticket's limit price; onRead(summary) feeds the AI context. */
export function OrderBook({ asset, onPick, onRead }) {
  const d = useDepth(asset);
  const [tab, setTab] = useState('book');
  const st = useMemo(() => (d && d.book ? bookStats(mergeBook(d.book, d.deep)) : null), [d]);
  const lad = useMemo(() => (d && d.book ? ladder(d.book, ROWS) : null), [d]);
  const flows = useMemo(() => (d ? [60000, 300000].map((windowMs) => aggressorFlow(d.trades, { now: d.now, windowMs, since: d.since, gapAt: d.gapAt })) : null), [d]);
  useEffect(() => { if (onRead && st && flows) onRead(readout(st, flows[0], flows[1], d.simulated)); }, [st, flows]);
  const action = d && d.simulated ? html`<${Badge} tone="amber" icon="cloud_off">Simulated<//>` : null;
  if (!st || !lad) {
    return html`<${Panel} title="Order book & trades" icon="swap_vert" action=${action} class="ob"><${Empty} icon="hourglass_top" title="Loading the order book…">Live depth and trades from Delta Exchange.<//><//>`;
  }
  const band = st.complete ? `±${(st.band * 100).toFixed(1)}%` : `±${(st.reach * 100).toFixed(2)}%`;
  return html`<${Panel} title="Order book & trades" icon="swap_vert" action=${action} class="ob">
    <div class="panel-body ob-body">
      <div class="ob-bal" title=${`Dollar value of resting buy orders vs sell orders within ${band} of the mid price. More resting buyers can cushion dips; more sellers can cap rallies. Orders can be pulled at any time.`}>
        <div class="row between"><span class="ob-bal-txt"><b class="up">Buyers ${pct(st.buyPct)}%</b><span class="muted"> · </span><b class="down">Sellers ${100 - pct(st.buyPct)}%</b></span><span class="xs muted">within ${band}</span></div>
        <div class="ob-gauge" role="img" aria-label=${`Buyers ${pct(st.buyPct)} percent, sellers ${100 - pct(st.buyPct)} percent`}><i class="b" style=${`width:${(st.buyPct * 100).toFixed(1)}%`}></i><i class="s"></i></div>
      </div>
      <div class="ob-flow">
        <${FlowLine} label="1 min" f=${flows[0]} hint="Taker flow: dollars of aggressive buys (orders that lifted the ask) vs aggressive sells (orders that hit the bid) in the last minute" />
        <${FlowLine} label="5 min" f=${flows[1]} hint="Taker flow over the last five minutes" />
      </div>
      <${Seg} block options=${TABS} value=${tab} onChange=${setTab} class="ob-tabs" />
      ${tab === 'book'
        ? html`<${Ladder} asset=${asset} lad=${lad} st=${st} onPick=${onPick} /><${Walls} asset=${asset} st=${st} />`
        : html`<${Tape} asset=${asset} trades=${d.trades} />`}
    </div>
  <//>`;
}
