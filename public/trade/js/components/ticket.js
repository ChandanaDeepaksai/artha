// Order ticket with risk-based sizing, live checks and an options-hedge suggestion.
import { html, useState, useEffect } from '../../../js/lib/ui.js';
import { Button, Field, Icon, Seg, Toggle, Badge } from '../kit.js';
import { useT, getT, runCommand, confirmT, preTradeT, toast, prices, equityNow } from '../store.js';
import { MARKETS, fmtPrice, fmtUsd, roundToTick } from '../core/markets.js';
import { sizePosition, checkPlan, liquidationPrice, rewardRisk, entryRef, takerCostRate } from '../core/risk.js';
import { riskBreakdown, liveRisk, orderOutcome } from '../ticket-math.js';
import { tradeCheck } from './pretrade.js';

const STAGE_NAME = { canary: 'Canary', testnet: 'Demo-account', full: 'Live' };

export function Ticket({ asset, atr, preset }) {
  const s = useT();
  // In live mode the worker clamps every order to its platform caps (e.g. the canary's $100 / 3x / 0.5%) — size with them.
  const { risk, caps, stage, capped } = liveRisk(s.settings, s.wstate);
  const m = MARKETS[asset];
  const px = prices()[asset];
  const [f, setF] = useState({ side: 'long', type: 'market', entry: '', entry2: '', sl: '', tp1: '', tp2: '', tp3: '', riskPct: risk.risk_pct, leverage: risk.default_leverage });
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const set = (p) => setF((x) => ({ ...x, ...p }));
  useEffect(() => { set({ entry: '', entry2: '', sl: '', tp1: '', tp2: '', tp3: '' }); setTried(false); }, [asset]);
  useEffect(() => { if (preset) set(preset); }, [preset]);
  // The worker never risks more than its cap on a live order (it lowers the per-order risk to it), so neither does the preview.
  const riskMax = caps ? Math.min(5, caps.maxRiskPct) : 5;
  const riskPct = caps ? Math.min(Number(f.riskPct) || 0, caps.maxRiskPct) : Number(f.riskPct);
  const levMax = Math.min(risk.max_leverage, m.maxLeverage);

  const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(/,/g, '')));
  const plan = {
    asset, side: f.side, entry_type: f.type,
    entry_low: f.type === 'market' ? null : num(f.entry), entry_high: f.type === 'zone' ? num(f.entry2) : num(f.entry),
    stop_loss: num(f.sl), take_profits: [num(f.tp1), num(f.tp2), num(f.tp3)].filter((x) => x > 0), leverage: Number(f.leverage) || 1,
  };
  if (plan.entry_type === 'zone' && plan.entry_low && plan.entry_high && plan.entry_low > plan.entry_high) [plan.entry_low, plan.entry_high] = [plan.entry_high, plan.entry_low];
  const equity = equityNow();
  const ref = entryRef(plan, px, risk.zone_entry);
  const feeRate = takerCostRate(risk);
  const sizing = sizePosition({ equity, riskPct, entry: ref, stop: plan.stop_loss, contractValue: m.contractValue, leverage: plan.leverage, maxLeverage: levMax, maxNotional: risk.max_notional_usd, feeRate, slippageBps: risk.slippage_bps });
  const check = checkPlan({ ...plan, id: 'ticket' }, { settings: { ...(s.settings || {}), risk }, price: px, openPlans: s.plans, equity, sizing });
  const rr = rewardRisk(plan, ref);
  const liq = liquidationPrice(plan.side, ref, sizing.leverage || plan.leverage);
  const costs = riskBreakdown({ entry: ref, stop: plan.stop_loss, contracts: sizing.contracts, contractValue: m.contractValue, feeRate, slippageBps: risk.slippage_bps });
  // Your rules and past mistakes for this exact trade (the worker re-checks the rules when it executes it).
  const draft = { ...plan, mode: (s.settings && s.settings.mode) || 'paper', risk_usd: sizing.riskUsd != null ? Math.round(sizing.riskUsd * 100) / 100 : null };
  const tc = tradeCheck(draft);
  const inlineWarn = tc.warnings.filter((w) => w.kind !== 'no_stop' && w.title !== 'No stop-loss');
  const autoN = tc.evals.length - tc.checklist.length;
  // Before a stop is typed, rules that need one (R:R, risk %, stop required) wait instead of flashing red.
  const slPending = !plan.stop_loss && !tried;
  const shownBroken = slPending ? tc.broken.filter((e) => !['min_rr', 'max_risk_pct', 'require_sl'].includes(e.type)) : tc.broken;

  function autoLevels() {
    if (!px) return;
    const a = atr && atr > 0 ? atr : px * 0.006;
    const e = ref || px;
    const dir = f.side === 'long' ? 1 : -1;
    const slp = e - dir * a * 1.5;
    const R = Math.abs(e - slp);
    set({ sl: String(roundToTick(slp, m.tick)), tp1: String(roundToTick(e + dir * R * 1.5, m.tick)), tp2: String(roundToTick(e + dir * R * 3, m.tick)), tp3: '' });
  }

  // Inline field errors (shown in red under each box). Empty required fields only complain after a submit attempt.
  function fieldErrors(force) {
    const bad = (v) => v !== '' && v != null && !(Number(String(v).replace(/,/g, '')) > 0);
    const e = {};
    if (f.type !== 'market') {
      if (f.entry === '') { if (force) e.entry = f.type === 'zone' ? 'Enter where the zone starts' : 'Enter your limit price'; } else if (bad(f.entry)) e.entry = 'Enter a valid price';
    }
    if (f.type === 'zone') {
      if (f.entry2 === '') { if (force) e.entry2 = 'Enter where the zone ends'; } else if (bad(f.entry2)) e.entry2 = 'Enter a valid price';
    }
    if (f.sl === '') { if (force && risk.require_sl) e.sl = 'Enter a stop loss — or tap Smart levels'; } else if (bad(f.sl)) e.sl = 'Enter a valid price';
    for (const k of ['tp1', 'tp2', 'tp3']) if (bad(f[k])) e[k] = 'Enter a valid price';
    return e;
  }
  const errs = fieldErrors(tried);

  async function submit() {
    setTried(true);
    if (Object.keys(fieldErrors(true)).length || !check.ok) return;
    const live = s.settings && s.settings.mode === 'live';
    const title = `${live ? 'LIVE' : 'Paper'} ${f.side.toUpperCase()} ${m.symbol}`;
    const body = `${sizing.contracts} contracts (${sizing.qty.toFixed(4)} ${asset}) · notional ${fmtUsd(sizing.notional)} · margin ${fmtUsd(sizing.margin)} at ${sizing.leverage}x · risk ${sizing.riskUsd != null ? fmtUsd(sizing.riskUsd) : '—'}${costs ? ` (incl. ${fmtUsd(costs.costs)} fees & slippage)` : ''}${check.warnings.length ? `\n\nNote: ${check.warnings.join('; ')}` : ''}`;
    const confirmLabel = live ? 'Send live order' : 'Place paper order';
    const pre = tradeCheck(draft);
    if (pre.broken.length) { toast(`Your rule “${pre.broken[0].label}”: ${pre.broken[0].detail}`, { tone: 'bad', duration: 8000 }); return; }
    const ok = pre.evals.length || pre.warnings.length
      ? await preTradeT({ title, body, evals: pre.evals, warnings: pre.warnings, confirmLabel, danger: live, requireText: live ? 'LIVE' : null })
      : await confirmT({ title, body, confirmLabel, danger: live, requireText: live ? 'LIVE' : null });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await runCommand('place_order', { asset, side: f.side, entry_type: f.type, entry_low: plan.entry_low, entry_high: plan.entry_high, stop_loss: plan.stop_loss, take_profits: plan.take_profits, leverage: plan.leverage, risk_pct: riskPct });
      // The worker re-checks the order when it executes it; a refused order must not read as "sent".
      const out = orderOutcome(res, { side: f.side, asset, plan: res && getT().plans.find((p) => p.id === res.planId) });
      toast(out.message, { tone: out.tone, duration: out.ok ? 4500 : 9000 });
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
        <${Field} label=${f.type === 'zone' ? 'Zone from' : 'Limit price'} htmlFor="tk-entry" error=${errs.entry}><input id="tk-entry" class="input mono" inputmode="decimal" aria-invalid=${!!errs.entry} placeholder=${P(px)} value=${f.entry} onInput=${(e) => set({ entry: e.currentTarget.value })} /><//>
        ${f.type === 'zone' && html`<${Field} label="Zone to" htmlFor="tk-entry2" error=${errs.entry2}><input id="tk-entry2" class="input mono" inputmode="decimal" aria-invalid=${!!errs.entry2} value=${f.entry2} onInput=${(e) => set({ entry2: e.currentTarget.value })} /><//>`}
      </div>`}
      <div class="form2">
        <${Field} label="Stop loss" htmlFor="tk-sl" error=${errs.sl}><input id="tk-sl" class="input mono" inputmode="decimal" aria-invalid=${!!errs.sl} value=${f.sl} onInput=${(e) => set({ sl: e.currentTarget.value })} placeholder="Required" /><//>
        <${Field} label="Take profit 1" htmlFor="tk-tp1" error=${errs.tp1}><input id="tk-tp1" class="input mono" inputmode="decimal" aria-invalid=${!!errs.tp1} value=${f.tp1} onInput=${(e) => set({ tp1: e.currentTarget.value })} /><//>
        <${Field} label="Take profit 2" htmlFor="tk-tp2" error=${errs.tp2}><input id="tk-tp2" class="input mono" inputmode="decimal" aria-invalid=${!!errs.tp2} value=${f.tp2} onInput=${(e) => set({ tp2: e.currentTarget.value })} /><//>
        <${Field} label="Take profit 3" htmlFor="tk-tp3" error=${errs.tp3}><input id="tk-tp3" class="input mono" inputmode="decimal" aria-invalid=${!!errs.tp3} value=${f.tp3} onInput=${(e) => set({ tp3: e.currentTarget.value })} /><//>
      </div>
      <button class="btn btn-ghost btn-sm" onClick=${autoLevels}><${Icon} name="auto_awesome" />Smart levels (1.5× ATR stop, 1.5R / 3R targets)</button>
      <div class="form2">
        <${Field} label=${`Risk ${riskPct}% of equity`}><input type="range" min=${Math.min(0.25, riskMax)} max=${riskMax} step="0.25" value=${riskPct} onInput=${(e) => set({ riskPct: e.currentTarget.value })} aria-label="Risk per trade, % of equity" /><//>
        <${Field} label=${`Leverage ${f.leverage}x`}><input type="range" min="1" max=${levMax} step="1" value=${f.leverage} onInput=${(e) => set({ leverage: e.currentTarget.value })} aria-label="Leverage" /><//>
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
        ${costs && html`<p class="pv-costs" title="Sizing counts taker fees (GST included) on the entry and on the stop's exit, plus slippage when the stop fills at market">Risk = <b>${fmtUsd(costs.move)}</b> move to the stop + <b>${fmtUsd(costs.costs)}</b> fees & slippage${equity > 0 ? html` · <b>${((costs.total / equity) * 100).toFixed(2)}%</b> of equity` : ''}</p>`}
      </div>
      ${caps && html`<div class="callout"><${Icon} name="verified_user" /><span><b>${STAGE_NAME[stage] || 'Live'} limits:</b> at most ${fmtUsd(caps.maxNotionalUsd, { dp: 0 })} per trade, ${caps.maxLeverage}x and ${caps.maxRiskPct}% risk — the trading server applies them to every live order${capped.length ? ', and this preview already does' : ''}.</span></div>`}
      ${!plan.stop_loss && risk.require_sl ? (!tried && html`<p class="xs muted">Every order needs a stop loss — type one or tap Smart levels.</p>`)
        : check.blockers.length > 0 && html`<div class="callout bad"><${Icon} name="block" /><span>${check.blockers[0]}</span></div>`}
      ${check.blockers.length === 0 && check.warnings.length > 0 && html`<div class="callout warn"><${Icon} name="warning" /><span>${check.warnings[0]}</span></div>`}
      ${m.options && plan.stop_loss && html`<div class="callout gold"><${Icon} name="shield" /><span>Hedge idea: a ${f.side === 'long' ? 'put' : 'call'} near ${P(plan.stop_loss)} caps gap risk beyond your stop — build it in <a href="#/options">Options</a>.</span></div>`}
      ${shownBroken.length > 0
        ? html`<div class="callout bad" data-test="ticket-rule"><${Icon} name="rule" /><span><b>Your rule:</b> ${shownBroken[0].label} — ${shownBroken[0].detail}.${shownBroken.length > 1 ? ` (+${shownBroken.length - 1} more)` : ''} <a href="#/bot">Edit rules</a></span></div>`
        : inlineWarn.length > 0 && html`<div class=${`callout ${inlineWarn[0].severity === 'high' ? 'bad' : 'warn'}`} data-test="ticket-mistake"><${Icon} name="psychology" /><span><b>${inlineWarn[0].title}.</b> ${inlineWarn[0].message}${inlineWarn.length > 1 ? ` · +${inlineWarn.length - 1} more` : ''}</span></div>`}
      ${tc.evals.length > 0 && html`<div class="rules-line" data-test="ticket-rules"><${Icon} name="checklist" /><span class="rl-text">${autoN ? (shownBroken.length ? `${shownBroken.length} of ${autoN} rule${autoN === 1 ? '' : 's'} broken` : autoN === 1 ? 'Your rule passes' : `All ${autoN} rules pass`) : ''}${autoN && tc.checklist.length ? ' · ' : ''}${tc.checklist.length ? `${tc.checklist.length} to tick before sending` : ''}</span><a href="#/bot">Edit</a></div>`}
      <${Button} variant=${f.side === 'long' ? 'up' : 'down'} size="lg" block loading=${busy} disabled=${!px || shownBroken.length > 0} onClick=${submit}>
        ${f.side === 'long' ? 'Buy / Long' : 'Sell / Short'} ${asset}
      <//>
    </div>
  </div>`;
}
