// Order ticket with risk-based sizing, live checks and an options-hedge suggestion.
import { html, useState, useMemo, useEffect } from '../../../js/lib/ui.js';
import { Button, Field, Icon, Seg, Toggle, Badge } from '../kit.js';
import { useT, runCommand, confirmT, prices, equityNow } from '../store.js';
import { MARKETS, fmtPrice, fmtUsd, roundToTick } from '../core/markets.js';
import { mergeRisk, sizePosition, checkPlan, liquidationPrice, rewardRisk, entryRef } from '../core/risk.js';

export function Ticket({ asset, atr, preset }) {
  const s = useT();
  const risk = mergeRisk(s.settings && s.settings.risk);
  const m = MARKETS[asset];
  const px = prices()[asset];
  const [f, setF] = useState({ side: 'long', type: 'market', entry: '', entry2: '', sl: '', tp1: '', tp2: '', tp3: '', riskPct: risk.risk_pct, leverage: risk.default_leverage });
  const [busy, setBusy] = useState(false);
  const set = (p) => setF((x) => ({ ...x, ...p }));
  useEffect(() => { set({ entry: '', entry2: '', sl: '', tp1: '', tp2: '', tp3: '' }); }, [asset]);
  useEffect(() => { if (preset) set(preset); }, [preset]);

  const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(/,/g, '')));
  const plan = {
    asset, side: f.side, entry_type: f.type,
    entry_low: f.type === 'market' ? null : num(f.entry), entry_high: f.type === 'zone' ? num(f.entry2) : num(f.entry),
    stop_loss: num(f.sl), take_profits: [num(f.tp1), num(f.tp2), num(f.tp3)].filter((x) => x > 0), leverage: Number(f.leverage) || 1,
  };
  if (plan.entry_type === 'zone' && plan.entry_low && plan.entry_high && plan.entry_low > plan.entry_high) [plan.entry_low, plan.entry_high] = [plan.entry_high, plan.entry_low];
  const equity = equityNow();
  const ref = entryRef(plan, px, risk.zone_entry);
  const sizing = useMemo(() => sizePosition({ equity, riskPct: Number(f.riskPct), entry: ref, stop: plan.stop_loss, contractValue: m.contractValue, leverage: plan.leverage, maxLeverage: Math.min(risk.max_leverage, m.maxLeverage), maxNotional: risk.max_notional_usd }), [equity, f, ref, asset]);
  const check = checkPlan({ ...plan, id: 'ticket' }, { settings: s.settings || {}, price: px, openPlans: s.plans, equity, sizing });
  const rr = rewardRisk(plan, ref);
  const liq = liquidationPrice(plan.side, ref, sizing.leverage || plan.leverage);

  function autoLevels() {
    if (!px) return;
    const a = atr && atr > 0 ? atr : px * 0.006;
    const e = ref || px;
    const dir = f.side === 'long' ? 1 : -1;
    const slp = e - dir * a * 1.5;
    const R = Math.abs(e - slp);
    set({ sl: String(roundToTick(slp, m.tick)), tp1: String(roundToTick(e + dir * R * 1.5, m.tick)), tp2: String(roundToTick(e + dir * R * 3, m.tick)), tp3: '' });
  }

  async function submit() {
    const live = s.settings && s.settings.mode === 'live';
    const ok = await confirmT({
      title: `${live ? 'LIVE' : 'Paper'} ${f.side.toUpperCase()} ${m.symbol}`,
      body: `${sizing.contracts} contracts (${sizing.qty.toFixed(4)} ${asset}) · notional ${fmtUsd(sizing.notional)} · margin ${fmtUsd(sizing.margin)} at ${sizing.leverage}x · risk ${sizing.riskUsd != null ? fmtUsd(sizing.riskUsd) : '—'}${check.warnings.length ? `\n\nNote: ${check.warnings.join('; ')}` : ''}`,
      confirmLabel: live ? 'Send live order' : 'Place paper order',
      danger: live,
      requireText: live ? 'LIVE' : null,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await runCommand('place_order', { asset, side: f.side, entry_type: f.type, entry_low: plan.entry_low, entry_high: plan.entry_high, stop_loss: plan.stop_loss, take_profits: plan.take_profits, leverage: plan.leverage, risk_pct: Number(f.riskPct) }, { success: `${f.side === 'long' ? 'Long' : 'Short'} ${asset} sent` });
    } catch { /* toast shown */ } finally { setBusy(false); }
  }

  const P = (v) => (v ? fmtPrice(asset, v) : '—');
  return html`<div class="panel ticket">
    <div class="panel-head"><h3><${Icon} name="bolt" />Order ticket</h3><span class=${`pill ${s.settings && s.settings.mode === 'live' ? 'live' : 'paper'}`}>${s.settings && s.settings.mode === 'live' ? 'LIVE' : 'PAPER'}</span></div>
    <div class="panel-body col gap-12">
      <div class="side-btns">
        <button class=${`side-btn long ${f.side === 'long' ? 'on' : ''}`} onClick=${() => set({ side: 'long' })}><${Icon} name="trending_up" />Long</button>
        <button class=${`side-btn short ${f.side === 'short' ? 'on' : ''}`} onClick=${() => set({ side: 'short' })}><${Icon} name="trending_down" />Short</button>
      </div>
      <${Seg} block options=${[{ value: 'market', label: 'Market' }, { value: 'limit', label: 'Limit' }, { value: 'zone', label: 'Zone' }]} value=${f.type} onChange=${(v) => set({ type: v })} />
      ${f.type !== 'market' && html`<div class=${f.type === 'zone' ? 'form2' : ''}>
        <${Field} label=${f.type === 'zone' ? 'Zone from' : 'Limit price'}><input class="input mono" inputmode="decimal" placeholder=${P(px)} value=${f.entry} onInput=${(e) => set({ entry: e.currentTarget.value })} /><//>
        ${f.type === 'zone' && html`<${Field} label="Zone to"><input class="input mono" inputmode="decimal" value=${f.entry2} onInput=${(e) => set({ entry2: e.currentTarget.value })} /><//>`}
      </div>`}
      <div class="form2">
        <${Field} label="Stop loss"><input class="input mono" inputmode="decimal" value=${f.sl} onInput=${(e) => set({ sl: e.currentTarget.value })} placeholder="required" /><//>
        <${Field} label="Take profit 1"><input class="input mono" inputmode="decimal" value=${f.tp1} onInput=${(e) => set({ tp1: e.currentTarget.value })} /><//>
        <${Field} label="Take profit 2"><input class="input mono" inputmode="decimal" value=${f.tp2} onInput=${(e) => set({ tp2: e.currentTarget.value })} /><//>
        <${Field} label="Take profit 3"><input class="input mono" inputmode="decimal" value=${f.tp3} onInput=${(e) => set({ tp3: e.currentTarget.value })} /><//>
      </div>
      <button class="btn btn-ghost btn-sm" onClick=${autoLevels}><${Icon} name="auto_awesome" />Smart levels (1.5× ATR stop, 1.5R / 3R targets)</button>
      <div class="form2">
        <${Field} label=${`Risk ${f.riskPct}% of equity`}><input type="range" min="0.25" max="5" step="0.25" value=${f.riskPct} onInput=${(e) => set({ riskPct: e.currentTarget.value })} /><//>
        <${Field} label=${`Leverage ${f.leverage}x`}><input type="range" min="1" max=${Math.min(risk.max_leverage, m.maxLeverage)} step="1" value=${f.leverage} onInput=${(e) => set({ leverage: e.currentTarget.value })} /><//>
      </div>
      <div class="preview">
        <div><span>Size</span><b>${sizing.contracts} ct</b></div>
        <div><span>Qty</span><b>${sizing.qty ? sizing.qty.toFixed(m.contractValue < 1 ? 3 : 0) : 0} ${asset}</b></div>
        <div><span>Notional</span><b>${fmtUsd(sizing.notional || 0, { dp: 0 })}</b></div>
        <div><span>Margin</span><b>${fmtUsd(sizing.margin || 0, { dp: 0 })}</b></div>
        <div><span>Risk</span><b class="down">${sizing.riskUsd != null ? fmtUsd(sizing.riskUsd) : '—'}</b></div>
        <div><span>R:R</span><b class=${rr.length && rr[rr.length - 1] >= 2 ? 'up' : ''}>${rr.length ? rr.map((x) => x.toFixed(1)).join(' / ') : '—'}</b></div>
        <div><span>Entry ≈</span><b>${P(ref)}</b></div>
        <div><span>Liq. ≈</span><b class="text2">${P(liq)}</b></div>
      </div>
      ${!plan.stop_loss && risk.require_sl ? html`<div class="callout info"><${Icon} name="shield" /><span>Set a stop loss — or tap Smart levels. Every order needs one.</span></div>`
        : check.blockers.length > 0 && html`<div class="callout bad"><${Icon} name="block" /><span>${check.blockers[0]}</span></div>`}
      ${check.blockers.length === 0 && check.warnings.length > 0 && html`<div class="callout warn"><${Icon} name="warning" /><span>${check.warnings[0]}</span></div>`}
      ${m.options && plan.stop_loss && html`<div class="callout gold"><${Icon} name="shield" /><span>Hedge idea: a ${f.side === 'long' ? 'put' : 'call'} near ${P(plan.stop_loss)} caps gap risk beyond your stop — build it in <a href="#/options">Options</a>.</span></div>`}
      <${Button} variant=${f.side === 'long' ? 'up' : 'down'} size="lg" block loading=${busy} disabled=${!check.ok || !px} onClick=${submit}>
        ${f.side === 'long' ? 'Buy / Long' : 'Sell / Short'} ${asset}
      <//>
    </div>
  </div>`;
}
