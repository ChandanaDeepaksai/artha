// "Mistakes to stop repeating" (Performance page): what the trade coach found in your closed trades, the money
// each habit cost, and a one-tap rule so it can't happen again. "Ask Trade AI" hands the finding to the assistant.
import { html, useMemo } from '../../../js/lib/ui.js';
import { useT, saveRules, toast } from '../store.js';
import { Panel, Icon, Button, Badge, Empty, Pnl } from '../kit.js';
import { askAssistant } from '../../../js/components/assistant.js';
import { mergeRisk } from '../core/risk.js';
import { normalizeRules, makeRule, sameRule, describeRule, ruleTz } from '../core/rules.js';
import { analyzeMistakes, COACH_MIN_TRADES } from '../core/mistakes.js';

const ICON = {
  no_stop: 'gpp_maybe', big_losses: 'trending_down', revenge: 'local_fire_department', overtrading: 'repeat', tilt: 'sentiment_dissatisfied',
  low_rr: 'balance', high_leverage: 'speed', oversized: 'unfold_more', bad_hours: 'schedule', weak_setup: 'block', weekend: 'weekend',
  cut_winners: 'content_cut', losing_source: 'group',
};
const pct = (x) => `${Math.round((Number(x) || 0) * 100)}%`;
const when = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

export function MistakesPanel({ plans }) {
  const s = useT();
  const st = s.settings || {};
  const tz = ruleTz(st);
  const riskPct = mergeRisk(st.risk).risk_pct;
  const a = useMemo(() => analyzeMistakes(plans, { tz, riskPct }), [plans, tz, riskPct]);
  const rules = normalizeRules(st.rules);
  const active = (rule) => rule && rules.items.some((r) => r.on && sameRule(r, rule));
  async function addRule(rule) {
    try {
      await saveRules({ ...rules, items: [...rules.items, makeRule(rule.type, rule.params || {}, rule.text || '')] });
      toast(`Rule added: ${describeRule(rule, tz)}`, { tone: 'good' });
    } catch (e) { toast(e.message, { tone: 'bad', duration: 10000 }); }
  }
  const ask = (f) => askAssistant(f
    ? `Coach me on this pattern in my trades: "${f.title}" — ${f.detail} Why does it keep happening, and what should I do differently next time?`
    : 'Review my closed trades like a trading coach: which mistakes do I keep repeating, what did each one cost me, and which rule should I add for each?');
  return html`<${Panel} title="Mistakes to stop repeating" icon="psychology" class="coach" action=${html`<${Button} size="xs" icon="auto_awesome" onClick=${() => ask(null)}>Ask Trade AI<//>`}>
    ${!a.ready ? html`<${Empty} icon="psychology" title=${`Your trade coach unlocks at ${COACH_MIN_TRADES} closed trades`}>You have ${a.trades} so far. ARTHA then looks for habits that cost you money — revenge trades, overtrading, moving stops, your worst hours — and warns you before you repeat them.<//>`
      : !a.findings.length ? html`<div class="panel-body"><div class="callout good" data-test="coach-clean"><${Icon} name="verified" /><span><b>No repeated mistakes found in your last ${a.trades} trades.</b> Keep following your rules — ARTHA keeps watching and will warn you if a costly habit appears.</span></div></div>`
      : html`<div class="coach-list" data-test="coach-list">${a.findings.map((f) => html`<article class=${`coach-card ${f.severity}`} key=${f.id} data-test="coach-card">
        <div class="coach-top">
          <span class="coach-ic"><${Icon} name=${ICON[f.kind] || 'warning'} /></span>
          <b class="grow">${f.title}</b>
          ${f.pnl < 0 && html`<${Pnl} value=${f.pnl} dp=${0} />`}
        </div>
        <p class="small text2">${f.detail}</p>
        <div class="coach-meta xs muted">
          <span>${f.count} trade${f.count === 1 ? '' : 's'}</span>
          <span>${pct(f.winRate)} won${f.baseWinRate != null ? ` (others ${pct(f.baseWinRate)})` : ''}</span>
          ${f.examples[0] && html`<span>latest ${f.examples[0].asset} ${f.examples[0].side} · ${when(f.examples[0].at)}</span>`}
        </div>
        <div class="row wrap gap-6 coach-act">
          ${f.rule ? (active(f.rule)
            ? html`<${Badge} tone="up" icon="check">Rule active<//>`
            : html`<${Button} size="xs" variant="primary" icon="add" onClick=${() => addRule(f.rule)} data-test="coach-add-rule">Add rule: ${describeRule(f.rule, tz)}<//>`) : null}
          ${f.tip && html`<span class="xs text2">${f.tip}</span>`}
          <${Button} size="xs" variant="ghost" icon="auto_awesome" onClick=${() => ask(f)}>Ask AI<//>
        </div>
      </article>`)}</div>`}
  <//>`;
}
