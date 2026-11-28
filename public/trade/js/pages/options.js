// Options: Delta's BTC/ETH chain, a strategy builder with payoff, and protection for open trades.
import { html, useState, useEffect, useMemo, useRef, useWidth } from '../../../js/lib/ui.js';
import { useT, runCommand, confirmT, prices } from '../store.js';
import { Panel, Seg, Icon, Badge, Button, Empty, Pnl, Coin } from '../kit.js';
import { Payoff } from '../components/payoff.js';
import { fetchChain } from '../market.js';
import { chainRows, groupChain, syntheticChain, hedgeMark, hedgePnl } from '../core/hedge.js';
import { STRATEGIES, buildStrategy, strategyMetrics, blackScholes } from '../core/options.js';
import { MARKETS, fmtPrice, fmtUsd } from '../core/markets.js';

const SEED = { BTC: 59300, ETH: 1650 };
const defaultQty = (asset) => (asset === 'BTC' ? 0.05 : 1);
export function fmtExp(iso) {
  const d = new Date(iso);
  const days = (d.getTime() - Date.now()) / 864e5;
  return `${d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })} · ${days < 1 ? `${Math.max(0, Math.round(days * 24))}h` : `${Math.round(days)}d`}`;
}

function useChain(asset) {
  const [st, setSt] = useState({ rows: [], synthetic: false, loading: true });
  useEffect(() => {
    let alive = true;
    async function load() {
      let raw = null;
      try { raw = await fetchChain(asset); } catch { raw = null; }
      if (!alive) return;
      if (raw && raw.length) setSt({ rows: chainRows(raw), synthetic: false, loading: false });
      else setSt({ rows: chainRows(syntheticChain(asset, prices()[asset] || SEED[asset])), synthetic: true, loading: false });
    }
    setSt({ rows: [], synthetic: false, loading: true });
    load();
    const t = setInterval(load, 30000);
    return () => { alive = false; clearInterval(t); };
  }, [asset]);
  return st;
}

function Chain({ spot, group, onPick }) {
  const all = group.rows.filter((r) => Math.abs(r.strike / spot - 1) <= 0.15);
  if (!all.length) return html`<${Empty} icon="table_rows" title="No strikes near the money" />`;
  const atmIdx = all.reduce((bi, r, i) => (Math.abs(r.strike - spot) < Math.abs(all[bi].strike - spot) ? i : bi), 0);
  const rows = all.slice(Math.max(0, atmIdx - 9), atmIdx + 10);
  const prem = (o) => (o && o.mark > 0 ? fmtUsd(o.mark, { dp: o.mark < 10 ? 2 : 1 }) : '—');
  const iv = (o) => (o && o.iv != null ? `${(o.iv * 100).toFixed(1)}%` : '—');
  const dl = (o) => (o && o.delta != null ? o.delta.toFixed(2) : '—');
  return html`<div class="tbl-wrap chain-wrap"><table class="tbl chain">
    <thead><tr><th class="r">Δ</th><th class="r">IV</th><th class="r">Call</th><th class="c">Strike</th><th>Put</th><th>IV</th><th>Δ</th></tr></thead>
    <tbody>${rows.map((r) => {
      const c = r.call;
      const p = r.put;
      const itmC = r.strike < spot;
      const itmP = r.strike > spot;
      return html`<tr class=${r === all[atmIdx] ? 'atm' : ''} key=${r.strike}>
        <td class=${`r num muted ${itmC ? 'itm' : ''}`}>${dl(c)}</td>
        <td class=${`r num muted ${itmC ? 'itm' : ''}`}>${iv(c)}</td>
        <td class=${`r num pick up ${itmC ? 'itm' : ''}`} onClick=${() => c && onPick(c)} title=${c ? `Buy ${c.symbol}` : ''}>${prem(c)}</td>
        <td class="strike num">${r.strike.toLocaleString('en-US')}</td>
        <td class=${`num pick down ${itmP ? 'itm' : ''}`} onClick=${() => p && onPick(p)} title=${p ? `Buy ${p.symbol}` : ''}>${prem(p)}</td>
        <td class=${`num muted ${itmP ? 'itm' : ''}`}>${iv(p)}</td>
        <td class=${`num muted ${itmP ? 'itm' : ''}`}>${dl(p)}</td>
      </tr>`;
    })}</tbody>
  </table></div>`;
}

function Builder({ asset, spot, group, legs, setLegs }) {
  const m = MARKETS[asset];
  const [preset, setPreset] = useState('');
  const [qty, setQty] = useState(defaultQty(asset));
  const [ref, width] = useWidth(700);
  useEffect(() => { setQty(defaultQty(asset)); setPreset(''); }, [asset]);
  const pick = (type, strike) => {
    const rows = ((group && group.rows) || []).filter((r) => r[type] && r[type].mark > 0);
    const best = rows.slice().sort((a, b) => Math.abs(a.strike - strike) - Math.abs(b.strike - strike))[0];
    if (best) { const o = best[type]; return { symbol: o.symbol, premium: o.mark, iv: o.iv || 0.55, expiry: o.expiry, strike: o.strike }; }
    const exp = (group && group.expiry) || new Date(Date.now() + 864e5).toISOString();
    const T = Math.max(1 / 365, (Date.parse(exp) - Date.now()) / (365 * 864e5));
    return { symbol: null, premium: blackScholes({ type, S: spot, K: strike, T, sigma: 0.55 }).price, iv: 0.55, expiry: exp, strike };
  };
  const apply = (id) => { setPreset(id); setLegs(buildStrategy(id, { spot, qty: Number(qty) || 0, chainPick: pick, futureEntry: spot })); };
  const seeded = useRef('');
  useEffect(() => {
    // Start with a protective put so the payoff is visible right away (once per asset).
    if (group && !legs.length && seeded.current !== asset) { seeded.current = asset; apply('protective_put'); }
  }, [group && group.expiry, asset]);
  const metrics = useMemo(() => (legs.length ? strategyMetrics(legs, spot) : null), [JSON.stringify(legs), spot]);
  const upd = (i, patch) => setLegs((L) => L.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const inf = (v) => (Math.abs(v) === Infinity ? 'Unlimited' : fmtUsd(v, { sign: true }));
  const step = asset === 'BTC' ? 0.01 : 0.1;
  return html`<${Panel} title="Strategy builder" icon="architecture" action=${html`<div class="row gap-6"><span class="xs muted">Size</span><div class="ig" style="width:124px"><input class="input mono" type="number" step=${step} min="0" value=${qty} onInput=${(e) => setQty(e.currentTarget.value)} aria-label="Size" /><span class="suffix">${asset}</span></div></div>`}>
    <div class="panel-body col gap-12">
      <div class="presets">${STRATEGIES.map((x) => html`<button class=${`preset ${preset === x.id ? 'on' : ''}`} key=${x.id} onClick=${() => apply(x.id)}><b>${x.label}</b><span>${x.note}</span></button>`)}</div>
      ${legs.length ? html`<div class="tbl-wrap"><table class="tbl legs">
        <thead><tr><th>Leg</th><th>Side</th><th class="r">Strike / entry</th><th>Expiry</th><th class="r">Premium</th><th class="r">Qty (${asset})</th><th class="r">Contracts</th><th></th></tr></thead>
        <tbody>${legs.map((l, i) => html`<tr key=${i}>
          <td><${Badge} tone=${l.kind === 'future' ? 'gold' : l.kind === 'call' ? 'up' : 'down'}>${l.kind}<//></td>
          <td><button class=${`chip ${l.side === 'long' ? 'on' : ''}`} onClick=${() => upd(i, { side: l.side === 'long' ? 'short' : 'long' })} title="Toggle buy / sell">${l.side === 'long' ? 'Buy' : 'Sell'}</button></td>
          <td class="r num">${l.kind === 'future' ? fmtPrice(asset, l.entry) : Number(l.strike).toLocaleString('en-US')}</td>
          <td class="small text2">${l.kind === 'future' ? 'perpetual' : fmtExp(l.expiry)}</td>
          <td class="r num">${l.kind === 'future' ? '—' : fmtUsd(l.premium, { dp: 2 })}</td>
          <td class="r"><input class="input mono qty" type="number" step=${step} min="0" value=${l.qty} onInput=${(e) => upd(i, { qty: Number(e.currentTarget.value) || 0 })} aria-label="Quantity" /></td>
          <td class="r num muted">${Math.round((Number(l.qty) || 0) / m.contractValue)}</td>
          <td><button class="icon-btn" title="Remove leg" onClick=${() => setLegs((L) => L.filter((_, j) => j !== i))}><${Icon} name="close" /></button></td>
        </tr>`)}</tbody></table></div>`
        : html`<div class="callout"><${Icon} name="info" /><span>Pick a preset or click a premium in the chain to add legs. Add a futures leg to see how options reshape a position’s risk.</span></div>`}
      <div class="row gap-8 wrap">
        <${Button} size="sm" icon="add" onClick=${() => setLegs((L) => [...L, { kind: 'future', side: 'long', qty: Number(qty) || 0, entry: spot }])}>Futures leg<//>
        ${legs.length > 0 && html`<${Button} size="sm" variant="ghost" icon="delete" onClick=${() => { setLegs([]); setPreset(''); }}>Clear<//>`}
      </div>
      ${metrics && html`<div class="metrics">
        <div><span>Max profit</span><b class="up">${inf(metrics.maxProfit)}</b></div>
        <div><span>Max loss</span><b class="down">${inf(metrics.maxLoss)}</b></div>
        <div><span>Breakeven</span><b>${metrics.breakevens.length ? metrics.breakevens.map((b) => Math.round(b).toLocaleString('en-US')).join(' · ') : '—'}</b></div>
        <div><span>${metrics.netPremium >= 0 ? 'Net credit' : 'Net debit'}</span><b>${fmtUsd(Math.abs(metrics.netPremium))}</b></div>
        <div><span>Net delta</span><b>${metrics.netDelta >= 0 ? '+' : ''}${metrics.netDelta.toFixed(3)} ${asset}</b></div>
      </div>`}
      <div ref=${ref}><${Payoff} legs=${legs} spot=${spot} width=${Math.max(320, width)} height=${280} /></div>
      <div class="callout info"><${Icon} name="info" /><span>The builder is for analysis. Protective options for your trades are bought and sold automatically (Autopilot → Options protection) or from “Protect open positions” above. Other combinations can be placed leg by leg on <a href="https://www.delta.exchange/app/options" target="_blank" rel="noopener noreferrer">Delta</a>.</span></div>
    </div>
  <//>`;
}

function Protect() {
  const s = useT();
  const hs = (s.settings && s.settings.hedge) || {};
  const live = s.settings && s.settings.mode === 'live';
  const open = s.plans.filter((p) => p.status === 'open' && MARKETS[p.asset] && MARKETS[p.asset].options);
  const [quotes, setQuotes] = useState({});
  const [busy, setBusy] = useState('');
  const run = async (key, fn) => { setBusy(key); try { await fn(); } catch { /* toast shown */ } finally { setBusy(''); } };
  const quote = (p) => run(`q${p.id}`, async () => { const r = await runCommand('hedge_quote', { planId: p.id }); setQuotes((q) => ({ ...q, [p.id]: r.suggestion })); });
  async function buy(p) {
    const q = quotes[p.id];
    const ok = await confirmT({
      title: `Protect ${p.side} ${p.asset}?`,
      body: q ? `Buy ${q.contracts}× ${q.symbol} for about ${fmtUsd(q.cost)}. ${q.note}.` : 'Buy the suggested protective option at market.',
      confirmLabel: 'Buy protection', danger: live, requireText: live ? 'LIVE' : null,
    });
    if (ok) run(`b${p.id}`, () => runCommand('add_hedge', { planId: p.id }, { success: 'Protection bought' }));
  }
  async function sell(p) {
    if (await confirmT({ title: 'Sell this hedge?', body: `Sells ${p.hedge.contracts}× ${p.hedge.symbol} at market. The futures position stays open without protection.`, confirmLabel: 'Sell hedge' })) {
      run(`s${p.id}`, () => runCommand('close_hedge', { planId: p.id }, { success: 'Hedge sold' }));
    }
  }
  return html`<${Panel} title="Protect open positions" icon="health_and_safety" action=${html`<a class="xs" href="#/bot">${hs.enabled ? `Auto-protection on · ${hs.budget_pct}% budget` : 'Auto-protection off'} →</a>`}>
    ${open.length ? html`<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>Position</th><th class="r">Size</th><th class="r">Entry</th><th class="r">Stop</th><th>Protection</th><th class="r">Hedge P&L</th><th class="r"></th></tr></thead>
      <tbody>${open.map((p) => {
        const h = p.hedge && p.hedge.status === 'open' ? p.hedge : null;
        const q = quotes[p.id];
        const mark = h ? hedgeMark(h, { spot: prices()[p.asset] }) : 0;
        return html`<tr key=${p.id}>
          <td><div class="row gap-8"><${Coin} asset=${p.asset} size=${22} /><b>${p.asset}</b><${Badge} tone=${p.side === 'long' ? 'up' : 'down'}>${p.side}<//></div></td>
          <td class="r num">${p.remaining} ct</td>
          <td class="r num">${fmtPrice(p.asset, p.entry_fill)}</td>
          <td class="r num down">${fmtPrice(p.asset, p.stop_loss)}</td>
          <td class="small">${h ? html`<span class="row gap-6"><${Icon} name="shield" class="violet" fill /><span class="mono">${h.contracts}× ${h.symbol}</span><span class="muted">paid ${h.entry_premium}</span></span>`
            : q ? html`<span class="mono">${q.contracts}× ${q.symbol}</span> <span class=${q.withinBudget ? 'muted' : 'down'}>≈ ${fmtUsd(q.cost)}${q.withinBudget ? '' : ' · over budget'}</span>`
              : html`<span class="muted">Unprotected</span>`}</td>
          <td class="r">${h ? html`<${Pnl} value=${hedgePnl(h, mark)} />` : html`<span class="faint">—</span>`}</td>
          <td class="r"><div class="row gap-6" style="justify-content:flex-end">${h
            ? html`<${Button} size="xs" loading=${busy === `s${p.id}`} onClick=${() => sell(p)}>Sell hedge<//>`
            : html`<${Button} size="xs" loading=${busy === `q${p.id}`} onClick=${() => quote(p)}>Quote<//><${Button} size="xs" variant="primary" icon="shield" loading=${busy === `b${p.id}`} onClick=${() => buy(p)}>Protect<//>`}</div></td>
        </tr>`;
      })}</tbody></table></div>`
      : html`<${Empty} icon="health_and_safety" title="No open BTC or ETH positions">When a BTC or ETH trade opens, buy a put (long) or call (short) here to cap gap risk beyond your stop.<//>`}
  <//>`;
}

export default function Options() {
  const s = useT();
  const [asset, setAsset] = useState(MARKETS[s.selected] && MARKETS[s.selected].options ? s.selected : 'BTC');
  const spot = prices()[asset] || SEED[asset];
  const chain = useChain(asset);
  const groups = useMemo(() => groupChain(chain.rows), [chain.rows]);
  const [exp, setExp] = useState(null);
  const group = groups.find((g) => g.expiry === exp) || groups[0];
  const [legs, setLegs] = useState([]);
  useEffect(() => { setLegs([]); setExp(null); }, [asset]);
  const addLeg = (o) => setLegs((L) => [...L, { kind: o.type, side: 'long', qty: defaultQty(asset), strike: o.strike, premium: o.mark || 0, iv: o.iv || 0.55, expiry: o.expiry, symbol: o.symbol }]);
  return html`<div>
    <div class="page-head">
      <div><h1 class="page-title">Options</h1><p class="page-sub">Delta’s BTC & ETH options — protect your futures or build defined-risk combinations.</p></div>
      <div class="row gap-8"><${Seg} options=${['BTC', 'ETH'].map((a) => ({ value: a, label: a }))} value=${asset} onChange=${setAsset} /><span class="pill"><${Coin} asset=${asset} size=${16} /><span class="num">${fmtPrice(asset, spot)}</span></span></div>
    </div>
    <${Protect} />
    <div class="grid mt-14">
      <div class="s5"><div class="panel">
        <div class="panel-head"><h3><${Icon} name="table_rows" />Option chain</h3>${chain.loading ? html`<${Badge}>Loading<//>` : chain.synthetic ? html`<${Badge} tone="amber" icon="cloud_off">Model prices<//>` : html`<${Badge} tone="up">Live · Delta<//>`}</div>
        <div class="chain-exp">${groups.length > 0 && html`<${Seg} options=${groups.slice(0, 6).map((g) => ({ value: g.expiry, label: fmtExp(g.expiry) }))} value=${group && group.expiry} onChange=${setExp} />`}</div>
        ${chain.loading && !groups.length ? html`<${Empty} icon="hourglass_top" title="Loading the chain…" />` : group ? html`<${Chain} spot=${spot} group=${group} onPick=${addLeg} />` : html`<${Empty} icon="table_rows" title="No options listed" />`}
        <p class="xs faint chain-note">${chain.synthetic ? 'Delta’s chain is unreachable — premiums are Black-Scholes estimates. ' : ''}Click a premium to add it to the builder · contract size ${MARKETS[asset].contractValue} ${asset} · expiries settle 12:00 UTC.</p>
      </div></div>
      <div class="s7 stack"><${Builder} asset=${asset} spot=${spot} group=${group} legs=${legs} setLegs=${setLegs} /></div>
    </div>
  </div>`;
}
