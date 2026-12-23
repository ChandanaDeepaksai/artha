// "My trading rules" (Autopilot page): add, switch off or delete your rules; quick-add the ones your own trade
// history suggests. Saved straight away (they don't wait for the page's Save bar).
import { html, useState, useMemo } from '../../../js/lib/ui.js';
import { useT, saveRules, toast } from '../store.js';
import { Panel, Icon, Button, Field, Toggle, Badge } from '../kit.js';
import { ASSETS } from '../core/markets.js';
import { mergeRisk } from '../core/risk.js';
import { RULE_TYPES, RULE_ORDER, MAX_RULES, normalizeRules, makeRule, sameRule, describeRule, defaultParams, ruleTz, tzLabel } from '../core/rules.js';
import { analyzeMistakes } from '../core/mistakes.js';

function ParamInput({ p, value, onChange }) {
  const id = `rule-p-${p.key}`;
  if (p.kind === 'time') return html`<${Field} label=${p.label} htmlFor=${id}><input id=${id} class="input mono" type="time" value=${value} onInput=${(e) => onChange(e.currentTarget.value)} /><//>`;
  if (p.kind === 'asset') return html`<${Field} label=${p.label} htmlFor=${id}><select id=${id} class="select" value=${value} onChange=${(e) => onChange(e.currentTarget.value)}>${ASSETS.map((a) => html`<option value=${a}>${a}</option>`)}</select><//>`;
  if (p.kind === 'side') return html`<${Field} label=${p.label} htmlFor=${id}><select id=${id} class="select" value=${value} onChange=${(e) => onChange(e.currentTarget.value)}><option value="long">Longs</option><option value="short">Shorts</option></select><//>`;
  return html`<${Field} label=${p.label} htmlFor=${id}><div class="ig"><input id=${id} class="input mono" type="number" min=${p.min} max=${p.max} step=${p.step} value=${value} onInput=${(e) => onChange(e.currentTarget.value === '' ? '' : Number(e.currentTarget.value))} />${p.suffix && html`<span class="suffix">${p.suffix}</span>`}</div><//>`;
}

export function RulesPanel() {
  const s = useT();
  const st = s.settings || {};
  const rules = normalizeRules(st.rules);
  const tz = ruleTz(st);
  const mode = st.mode === 'live' ? 'live' : 'paper';
  const [type, setType] = useState('');
  const [params, setParams] = useState({});
  const [text, setText] = useState('');
  const [busy, setBusy] = useState('');
  const analysis = useMemo(() => analyzeMistakes(s.plans.filter((p) => (p.mode || 'paper') === mode), { tz, riskPct: mergeRisk(st.risk).risk_pct }), [s.plans, mode, tz]);
  const suggestions = analysis.findings.filter((f) => f.rule && !rules.items.some((r) => sameRule(r, f.rule))).slice(0, 3);
  const full = rules.items.length >= MAX_RULES;

  async function commit(next, msg, key = 'save') {
    setBusy(key);
    try { await saveRules(next); if (msg) toast(msg, { tone: 'good' }); return true; } catch (e) { toast(e.message, { tone: 'bad', duration: 10000 }); return false; } finally { setBusy(''); }
  }
  function pick(t) { setType(t); setParams(defaultParams(t)); setText(''); }
  async function add(rule, fromEditor = false) {
    if (full) { toast(`You can keep up to ${MAX_RULES} rules — delete one first`, { tone: 'bad' }); return; }
    if (rule.type === 'custom' && !String(rule.text || '').trim()) { toast('Write the rule in your own words first', { tone: 'bad' }); return; }
    if (rules.items.some((r) => sameRule(r, rule))) { toast('You already have this rule', { tone: 'warn' }); return; }
    const ok = await commit({ ...rules, items: [...rules.items, makeRule(rule.type, rule.params || {}, rule.text || '')] }, 'Rule added — it applies from your next trade', 'add');
    if (ok && fromEditor) { setType(''); setText(''); }
  }
  const set = (patch) => commit({ ...rules, ...patch });
  const setItem = (id, patch) => commit({ ...rules, items: rules.items.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  const remove = (id) => commit({ ...rules, items: rules.items.filter((r) => r.id !== id) }, 'Rule deleted');
  const def = RULE_TYPES[type];
  const auto = rules.items.filter((r) => r.type !== 'custom').length;
  const checklist = rules.items.length - auto;

  return html`<${Panel} title="My trading rules" icon="checklist" id="rules" action=${html`<span class="xs muted">${rules.items.length ? `${auto} auto-checked · ${checklist} checklist` : 'checked before every trade'}</span>`}>
    <div class="panel-body col gap-12" data-test="rules-panel">
      <p class="small text2">Write down the rules you trade by. <b>Auto-checked</b> rules block any trade that breaks them — manual or autopilot. <b>Checklist</b> rules are your own words: you tick each one before a manual trade.</p>
      ${rules.items.length ? html`<div class="rule-list">${rules.items.map((r) => html`<div class=${`rule-row ${r.on ? '' : 'off'}`} key=${r.id} data-test="rule-row">
        <${Toggle} checked=${r.on} onChange=${(v) => setItem(r.id, { on: v })} />
        <div class="grow" style="min-width:0"><b class="rule-text">${describeRule(r, tz)}</b><span class="xs muted">${r.type === 'custom' ? 'Checklist — you tick it before each manual trade' : 'Auto-checked — trades that break it are blocked'}</span></div>
        <${Badge} tone=${r.type === 'custom' ? 'gold' : 'blue'}>${r.type === 'custom' ? 'Checklist' : 'Auto'}<//>
        <button class="icon-btn" title="Delete rule" aria-label=${`Delete rule: ${describeRule(r, tz)}`} onClick=${() => remove(r.id)}><${Icon} name="delete" /></button>
      </div>`)}</div>` : html`<div class="callout info"><${Icon} name="lightbulb" /><span>No rules yet. Start with one or two you break most often — for example a cool-down after a loss, or a daily trade limit.</span></div>`}

      ${suggestions.length > 0 && html`<div class="rule-sugg">
        <span class="label">Suggested from your trades</span>
        <div class="row wrap gap-6">${suggestions.map((f) => html`<button class="chip" key=${f.id} title=${f.detail} onClick=${() => add(f.rule)} data-test="rule-suggestion"><${Icon} name="add" />${describeRule(f.rule, tz)}</button>`)}</div>
      </div>`}

      <div class="rule-add">
        <${Field} label="Add a rule" htmlFor="rule-type">
          <select id="rule-type" class="select" value=${type} onChange=${(e) => pick(e.currentTarget.value)} disabled=${full} data-test="rule-type">
            <option value="">${full ? `Rule limit reached (${MAX_RULES})` : 'Choose a rule…'}</option>
            <optgroup label="Auto-checked (enforced)">${RULE_ORDER.filter((k) => k !== 'custom').map((k) => html`<option value=${k}>${RULE_TYPES[k].name}</option>`)}</optgroup>
            <optgroup label="Checklist (you tick it)"><option value="custom">${RULE_TYPES.custom.name}</option></optgroup>
          </select>
        <//>
        ${def && type !== 'custom' && def.params.length > 0 && html`<div class="rule-params">${def.params.map((p) => html`<${ParamInput} key=${p.key} p=${p} value=${params[p.key] ?? p.def} onChange=${(v) => setParams((x) => ({ ...x, [p.key]: v }))} />`)}</div>`}
        ${type === 'custom' && html`<${Field} label="Your rule" htmlFor="rule-text" hint="e.g. “The 1h trend agrees with my trade” · “I wrote my exit plan before entering”"><input id="rule-text" class="input" maxlength="160" placeholder="Write it the way you'd say it to yourself" value=${text} onInput=${(e) => setText(e.currentTarget.value)} data-test="rule-text" /><//>`}
        ${def && html`<div class="row wrap gap-8 rule-add-foot">
          <span class="xs muted grow">${type === 'custom' ? 'Shown as a tick box before every manual trade.' : `Preview: “${describeRule({ type, params }, tz)}”`}</span>
          <${Button} variant="primary" size="sm" icon="add" loading=${busy === 'add'} onClick=${() => add({ type, params, text }, true)} data-test="rule-add">Add rule<//>
        </div>`}
      </div>

      <div class="rule-opts">
        <${Toggle} checked=${rules.autopilot} onChange=${(v) => set({ autopilot: v })} label="Autopilot follows my auto-checked rules" />
        <${Toggle} checked=${rules.autopilot_checklist} onChange=${(v) => set({ autopilot_checklist: v })} label="Autopilot waits for my checklist when I have checklist rules" />
        <${Toggle} checked=${rules.mistakes} onChange=${(v) => set({ mistakes: v })} label="Warn me before I repeat a past mistake" />
        <p class="xs muted">The autopilot can’t read checklist rules, so it turns those signals into “Needs approval” for you to tick in Signals. Times use ${tzLabel(tz)}.</p>
      </div>
    </div>
  <//>`;
}
