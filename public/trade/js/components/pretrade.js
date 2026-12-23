// Pre-trade check: before a manual order (or approving an autopilot plan) ARTHA shows the past mistakes this
// trade repeats and your rules as a checklist. The confirm button stays disabled until every checklist rule is
// ticked and no auto-checked rule is broken. The worker enforces the auto-checked rules again on its side.
import { html, useState } from '../../../js/lib/ui.js';
import { useT, getT, prices, equityNow } from '../store.js';
import { Modal, Button, Icon } from '../kit.js';
import { mergeRisk } from '../core/risk.js';
import { normalizeRules, buildRuleContext, evaluateRules, ruleTz } from '../core/rules.js';
import { analyzeMistakes, checkMistakes } from '../core/mistakes.js';

let memo = { key: '', value: null };
/** Mistake analysis of your closed trades in this mode (memoised on the plan list). */
export function coachAnalysis(mode) {
  const s = getT();
  const tz = ruleTz(s.settings);
  const riskPct = mergeRisk(s.settings && s.settings.risk).risk_pct;
  const key = `${mode}|${tz}|${riskPct}|${s.plans.length}|${s.plans.map((p) => `${p.id}:${p.status}:${p.realized_pnl}:${p.closed_at}`).join(',')}`;
  if (memo.key !== key) memo = { key, value: analyzeMistakes(s.plans.filter((p) => (p.mode || 'paper') === mode), { tz, riskPct }) };
  return memo.value;
}

/**
 * Rules + mistake warnings for a trade from the current state. `draft` is a plan-shaped object (asset, side,
 * entry_type, entry_low/high, stop_loss, take_profits, leverage, risk_usd, author). `excludeId`: the plan being
 * approved (so it isn't counted as one of today's trades).
 */
export function tradeCheck(draft, { excludeId = null } = {}) {
  const s = getT();
  const st = s.settings || {};
  const mode = st.mode === 'live' ? 'live' : 'paper';
  const rules = normalizeRules(st.rules);
  const tz = ruleTz(st);
  const risk = mergeRisk(st.risk);
  const px = prices();
  const nowMs = Date.now();
  const ctx = buildRuleContext({ plans: s.plans, nowMs, tz, mode, excludeId, prices: px });
  const evals = evaluateRules(rules, { plan: draft, ctx, equity: equityNow(), price: px[draft.asset], zoneEntry: risk.zone_entry });
  const warnings = rules.mistakes
    ? checkMistakes({ ...draft, id: excludeId || draft.id || null }, { plans: s.plans.filter((p) => (p.mode || 'paper') === mode), nowMs, tz, riskPct: risk.risk_pct, analysis: coachAnalysis(mode), price: px[draft.asset], zoneEntry: risk.zone_entry, mode })
    : [];
  return { rules, evals, warnings, broken: evals.filter((e) => e.auto && e.pass === false), checklist: evals.filter((e) => !e.auto) };
}

export function PreTradeHost() {
  const s = useT();
  const d = s.pretrade;
  // Ticks and the typed confirmation belong to one dialog, never carried into the next one.
  const [st, setSt] = useState({ d: null, ticked: {}, typed: '' });
  if (!d) return null;
  const cur = st.d === d ? st : { d, ticked: {}, typed: '' };
  const evals = d.evals || [];
  const warnings = d.warnings || [];
  const checklist = evals.filter((e) => !e.auto);
  const broken = evals.filter((e) => e.auto && e.pass === false);
  const autoCount = evals.length - checklist.length;
  const ticked = checklist.filter((e) => cur.ticked[e.id]).length;
  const typedOk = !d.requireText || cur.typed.trim().toUpperCase() === d.requireText;
  const ok = broken.length === 0 && ticked === checklist.length && typedOk;
  const toggle = (id) => setSt({ ...cur, ticked: { ...cur.ticked, [id]: !cur.ticked[id] } });
  const left = checklist.length - ticked;
  return html`<${Modal} title=${d.title} onClose=${() => d.resolve(false)} footer=${html`
    <span class="grow xs muted pt-count">${broken.length ? 'Fix the broken rule to continue' : left > 0 ? `Tick ${left} more rule${left === 1 ? '' : 's'} to continue` : !typedOk ? `Type ${d.requireText} to continue` : 'All rules checked'}</span>
    <${Button} variant="ghost" onClick=${() => d.resolve(false)}>Cancel<//>
    <${Button} variant=${d.danger ? 'danger' : 'primary'} icon="check" disabled=${!ok} onClick=${() => d.resolve(true)} data-test="pretrade-confirm">${d.confirmLabel || 'Confirm'}<//>`}>
    <div class="pt" data-test="pretrade">
      ${d.body && html`<p class="text2 pt-body">${d.body}</p>`}
      ${warnings.length > 0 && html`<section class="pt-sec">
        <div class="pt-h warn"><${Icon} name="psychology" /><b>You’ve made this mistake before</b></div>
        ${warnings.map((w) => html`<div class=${`pt-warn ${w.severity}`} key=${w.id} data-test="pretrade-warning"><${Icon} name=${w.severity === 'high' ? 'error' : 'warning'} fill /><div><b>${w.title}</b><span>${w.message}</span></div></div>`)}
      </section>`}
      <section class="pt-sec">
        <div class="pt-h"><${Icon} name="checklist" /><b>Your rules</b><span class="xs muted">${evals.length ? `${autoCount ? `${autoCount} auto-checked` : ''}${autoCount && checklist.length ? ' · ' : ''}${checklist.length ? `${ticked}/${checklist.length} ticked` : ''}` : ''}</span></div>
        ${evals.length ? html`<ul class="pt-rules">
          ${evals.map((e) => (e.auto
            ? html`<li class=${`pt-rule ${e.pass === false ? 'bad' : 'ok'}`} key=${e.id}><${Icon} name=${e.pass === false ? 'cancel' : 'check_circle'} fill /><div class="grow"><b>${e.label}</b><span class="xs muted">${e.detail}</span></div><span class="pt-tag">${e.pass === false ? 'Broken' : 'Auto-checked'}</span></li>`
            : html`<li class=${`pt-rule chk ${cur.ticked[e.id] ? 'on' : ''}`} key=${e.id}><label><input type="checkbox" checked=${!!cur.ticked[e.id]} onChange=${() => toggle(e.id)} data-test="pretrade-check" /><b>${e.label}</b></label></li>`))}
        </ul>` : html`<p class="xs muted">No personal rules yet — add them in <a href="#/bot" onClick=${() => d.resolve(false)}>Autopilot → My trading rules</a>.</p>`}
      </section>
      ${broken.length > 0 && html`<div class="callout bad" data-test="pretrade-broken"><${Icon} name="block" /><span>This trade breaks ${broken.length === 1 ? 'your rule' : `${broken.length} of your rules`}, so it can’t be sent. ${broken.length === 1 ? `${broken[0].label}: ${broken[0].detail}.` : ''}</span></div>`}
      ${d.requireText && html`<div class="field mt-12"><label for="pt-typed">Type <code>${d.requireText}</code> to confirm</label><input id="pt-typed" class="input mono" autocomplete="off" spellcheck="false" value=${cur.typed} onInput=${(e) => setSt({ ...cur, typed: e.currentTarget.value })} /></div>`}
    </div>
  <//>`;
}
