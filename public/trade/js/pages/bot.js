// Autopilot: bot switches, sources, risk rules, options hedging and alerts.
import { html, useState, useEffect } from '../../../js/lib/ui.js';
import { useT, getT, saveSettings, runCommand, confirmT, toast, requestNotifications, pushAlert, openPriceAlert, activateKillSwitch, KILL_SWITCH_CONFIRM } from '../store.js';
import { PriceAlertList } from '../components/price-alerts.js';
import { mergeAlerts } from '../core/alerts.js';
import { Panel, Seg, Icon, Badge, Button, Field, Toggle } from '../kit.js';
import { mergeRisk } from '../core/risk.js';
import { ASSETS } from '../core/markets.js';
import { DEFAULT_HEDGE } from '../core/hedge.js';
import { protectionAlert } from '../server-status.js';
import { RulesPanel } from '../components/rules-panel.js';
import { normalizeQuant, roster } from '../core/quant/settings.js';
import { isStrategy } from '../core/quant/trader.js';

const NUM = (label, key, o = {}) => ({ label, key, type: 'num', step: 1, min: 0, ...o });
const GROUPS = [
  { title: 'Position sizing', icon: 'straighten', fields: [
    NUM('Risk per trade', 'risk_pct', { step: 0.25, min: 0.1, max: 10, suffix: '%', hint: 'Equity lost if the stop is hit' }),
    NUM('Default leverage', 'default_leverage', { min: 1, max: 100, suffix: 'x', hint: 'Used when a post names none' }),
    NUM('Max leverage', 'max_leverage', { min: 1, max: 200, suffix: 'x' }),
    NUM('Max notional per trade', 'max_notional_usd', { step: 100, suffix: 'USD' }),
    NUM('Max open trades', 'max_positions', { min: 1, max: 20 }),
  ] },
  { title: 'Protection', icon: 'shield', fields: [
    NUM('Daily loss limit', 'max_daily_loss_pct', { step: 0.5, min: 0.5, max: 50, suffix: '%', hint: 'Hitting it trips the kill switch' }),
    { label: 'Require a stop loss', key: 'require_sl', type: 'bool', hint: 'Plans without a stop are blocked' },
    NUM('Don’t chase beyond', 'max_chase_pct', { step: 0.1, max: 10, suffix: '%', hint: 'Skip if price already ran past the entry zone' }),
    NUM('Entry timeout', 'entry_timeout_min', { step: 15, min: 5, suffix: 'min', hint: 'Unfilled entries and approvals expire' }),
    NUM('Max post age', 'max_tweet_age_min', { min: 1, max: 120, suffix: 'min', hint: 'Older posts (after downtime) are never traded' }),
  ] },
  { title: 'Signal quality', icon: 'psychology', fields: [
    NUM('Min analyser confidence', 'min_confidence', { step: 0.05, max: 1, hint: '0–1 · required for auto-execution' }),
    NUM('Min technical confluence', 'min_confluence', { max: 9, hint: 'Checks that must agree on 15m (0 = off)' }),
    { label: 'Tradable assets', key: 'allowed_assets', type: 'assets' },
  ] },
  { title: 'Trade management', icon: 'tune', fields: [
    { label: 'Take-profit split', key: 'tp_split', type: 'split', hint: '% of the position closed at TP1 / TP2 / TP3' },
    { label: 'Stop to breakeven after TP1', key: 'breakeven_after_tp1', type: 'bool' },
    { label: 'Zone entries', key: 'zone_entry', type: 'select', options: [['mid', 'Middle of the zone'], ['edge', 'Best edge of the zone']] },
    { label: '“Cancel” also closes a filled trade', key: 'cancel_closes_open', type: 'bool' },
    { label: 'Follow SL moves & closes automatically', key: 'follow_updates', type: 'bool', hint: 'Off = suggested in Signals for approval' },
  ] },
  { title: 'Costs (paper simulation)', icon: 'receipt_long', fields: [
    NUM('Slippage', 'slippage_bps', { max: 100, suffix: 'bps' }),
    NUM('Taker fee', 'taker_fee', { step: 0.0001, max: 0.01, hint: 'Fraction — 0.0005 = 0.05%' }),
    NUM('Maker fee', 'maker_fee', { step: 0.0001, max: 0.01 }),
  ] },
];

const editable = (st) => ({
  sources: st.sources || [], risk: mergeRisk(st.risk), hedge: { ...DEFAULT_HEDGE, ...(st.hedge || {}) },
  telegram_chat_id: st.telegram_chat_id || '', sync_to_artha: st.sync_to_artha !== false, fx_usd_inr: Number(st.fx_usd_inr) || 88,
  alerts: withoutLevels(mergeAlerts(st.alerts)),
});
// Price alerts are edited on their own (chart, bell, list below) — keep them out of the draft.
function withoutLevels({ levels, ...rest }) { return rest; }
const clone = (x) => JSON.parse(JSON.stringify(x));

function RiskField({ f, value, onChange }) {
  if (f.type === 'bool') return html`<div class="rf rf-bool"><${Toggle} checked=${value} onChange=${onChange} label=${f.label} />${f.hint && html`<span class="hint">${f.hint}</span>`}</div>`;
  if (f.type === 'select') return html`<${Field} label=${f.label} class="rf"><select class="select" value=${value} onChange=${(e) => onChange(e.currentTarget.value)}>${f.options.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select><//>`;
  if (f.type === 'assets') return html`<${Field} label=${f.label} class="rf"><div class="row wrap gap-6">${ASSETS.map((a) => {
    const on = (value || []).includes(a);
    return html`<button class=${`chip ${on ? 'on' : ''}`} onClick=${() => onChange(on ? value.filter((x) => x !== a) : [...(value || []), a])}>${a}</button>`;
  })}</div><//>`;
  if (f.type === 'split') {
    const v = [0, 1, 2].map((i) => (value || [])[i] ?? '');
    return html`<${Field} label=${f.label} hint=${f.hint} class="rf"><div class="form3">${v.map((x, i) => html`<div class="ig"><input class="input mono" type="number" min="0" max="100" value=${x} onInput=${(e) => { const n = [...v]; n[i] = e.currentTarget.value === '' ? '' : Number(e.currentTarget.value); onChange(n.filter((y) => y !== '')); }} aria-label=${`TP${i + 1} %`} /><span class="suffix">TP${i + 1}</span></div>`)}</div><//>`;
  }
  return html`<${Field} label=${f.label} hint=${f.hint} class="rf"><div class="ig">
    <input class="input mono" type="number" step=${f.step} min=${f.min} max=${f.max} value=${value} onInput=${(e) => onChange(e.currentTarget.value === '' ? '' : Number(e.currentTarget.value))} />
    ${f.suffix && html`<span class="suffix">${f.suffix}</span>`}
  </div><//>`;
}

/** The strategies have their own page; this is the way there and a one-line status. */
function StrategiesLink({ s }) {
  const q = normalizeQuant(s.settings && s.settings.quant);
  const row = s.quant || {};
  const votes = roster(q, { verdicts: row.track || {}, now: Date.now() / 1000 }).filter((x) => x.state === 'voting').length;
  const open = s.plans.filter((p) => isStrategy(p) && p.status === 'open').length;
  const live = s.settings && s.settings.mode === 'live';
  const text = !q.on ? 'Off. The bot can build, test and trade its own strategies on paper.'
    : row.state && row.state.paused ? 'Paused after a large fall. Have a look.'
      : `${votes} strategies vote · ${open ? `${open} ${open === 1 ? 'trade' : 'trades'} open` : 'no trade open'} · ${live ? (q.live ? 'approved for real money' : 'watching only in live mode') : 'on paper'}`;
  return html`<a class="panel pad q-link" href="#/quant"><span class="q-ic"><${Icon} name="labs" /></span><span class="grow"><b>Quant lab strategies</b><span class="small text2">${text}</span></span><${Icon} name="chevron_right" class="faint" /></a>`;
}

function Flow() {
  const steps = [
    ['forum', 'New post', 'Polled from X every ~10 s'],
    ['psychology', 'Analyse', 'Rules engine + optional AI'],
    ['shield', 'Risk checks', 'Stop, size, chase, limits'],
    ['bolt', 'Execute or ask', 'Bracket order with SL/TP'],
    ['tune', 'Manage', 'Follows SL moves & cancels'],
    ['notifications_active', 'Log & alert', 'Dashboard + Telegram'],
  ];
  return html`<div class="flow">${steps.map(([i, t, d], k) => html`<div class="flow-step" key=${t}><span class="flow-ic"><${Icon} name=${i} /></span><b>${t}</b><span class="xs muted">${d}</span>${k < steps.length - 1 && html`<${Icon} name="chevron_right" class="flow-arrow faint" />`}</div>`)}</div>`;
}

export default function Bot() {
  const s = useT();
  const st = s.settings || {};
  const base = editable(st);
  const [draft, setDraft] = useState(() => clone(base));
  const [saving, setSaving] = useState(false);
  const [srcErr, setSrcErr] = useState({});
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  useEffect(() => { if (!dirty) setDraft(clone(base)); }, [JSON.stringify(base)]);
  const statuses = (s.wstate && s.wstate.statuses) || {};
  const demo = s.mode === 'demo';

  const setRisk = (k, v) => setDraft((d) => ({ ...d, risk: { ...d.risk, [k]: v } }));
  const setHedge = (k, v) => setDraft((d) => ({ ...d, hedge: { ...d.hedge, [k]: v } }));
  const setAlert = (k, v) => setDraft((d) => ({ ...d, alerts: { ...d.alerts, [k]: v } }));
  const setSrc = (i, patch) => setDraft((d) => ({ ...d, sources: d.sources.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));

  async function now(patch, msg) {
    try { await saveSettings(patch); if (msg) toast(msg, { tone: 'good' }); } catch (e) { toast(e.message, { tone: 'bad' }); }
  }
  async function setMode(mode) {
    if (mode === st.mode) return;
    if (mode === 'paper') return now({ mode: 'paper' }, 'Back to paper trading');
    if (demo) { toast('The demo trades on paper only — live trading needs the autopilot server (see Setup)', { tone: 'warn' }); return; }
    const ok = await confirmT({
      title: 'Switch to LIVE trading?',
      body: 'From now on, approved plans send REAL orders to Delta Exchange with real money (only if the autopilot server is set up for live trading with your Delta API keys). Practise on Delta’s demo account first.',
      confirmLabel: 'Go live', danger: true, requireText: 'LIVE',
    });
    if (ok) now({ mode: 'live' }, 'Live mode on — approved plans will hit Delta');
  }
  async function kill() {
    const on = !st.kill_switch;
    if (on && !(await confirmT(KILL_SWITCH_CONFIRM))) return;
    try {
      if (on) await activateKillSwitch();
      else await runCommand('kill_switch', { on: false }, { success: 'Kill switch released' });
    } catch { /* toast */ }
  }
  async function save() {
    const clean = (h) => String(h || '').trim().replace(/^@/, '').replace(/^https?:\/\/(x|twitter)\.com\//i, '').split(/[/?#]/)[0];
    const errs = {};
    draft.sources.forEach((x, i) => { const h = clean(x.handle); if (h && !/^[A-Za-z0-9_]{1,15}$/.test(h)) errs[i] = 'Use only letters, numbers or _ (up to 15), e.g. @tradername'; });
    setSrcErr(errs);
    if (Object.keys(errs).length) return;
    const sources = draft.sources.map((x) => ({ ...x, handle: clean(x.handle) })).filter((x) => x.handle);
    const risk = { ...draft.risk };
    for (const g of GROUPS) for (const f of g.fields) if (f.type === 'num') risk[f.key] = Math.min(f.max ?? Infinity, Math.max(f.min ?? 0, Number(risk[f.key]) || 0));
    if (!risk.allowed_assets.length) { toast('Pick at least one tradable asset', { tone: 'bad' }); return; }
    if (risk.default_leverage > risk.max_leverage) risk.default_leverage = risk.max_leverage;
    setSaving(true);
    try {
      const al = draft.alerts;
      const alerts = { ...al, move_pct: Math.max(0.2, Number(al.move_pct) || 1), move_window_min: Math.min(120, Math.max(1, Number(al.move_window_min) || 5)), big_candle_atr: Math.max(1.2, Number(al.big_candle_atr) || 2.5), big_candle_min_pct: Math.max(0, Number(al.big_candle_min_pct) || 0), cooldown_min: Math.max(1, Number(al.cooldown_min) || 15), levels: mergeAlerts(getT().settings && getT().settings.alerts).levels };
      await saveSettings({ sources, risk, alerts, hedge: { ...draft.hedge, budget_pct: Number(draft.hedge.budget_pct) || 0 }, telegram_chat_id: String(draft.telegram_chat_id || '').trim() || null, sync_to_artha: draft.sync_to_artha, fx_usd_inr: Number(draft.fx_usd_inr) || 88 });
      toast('Autopilot settings saved', { tone: 'good' });
    } catch (e) { toast(e.message, { tone: 'bad' }); } finally { setSaving(false); }
  }

  const liveReady = statuses.live_enabled;
  const bare = protectionAlert(s);
  return html`<div class=${dirty ? 'has-save' : ''}>
    <div class="page-head"><div><h1 class="page-title">Autopilot</h1><p class="page-sub">Trade automation, risk rules, options protection and optional X sources.</p></div></div>
    <div class="grid">
      <div class="s7 stack">
        <${Panel} title="Controls" icon="smart_toy">
          <div class="panel-body pilot">
            <div class="pilot-row"><div><b>Manage trades & optional X posts</b><span class="xs muted">${demo ? 'Demo feed with sample posts' : 'Runs trade management, alerts and any connected X sources'}</span></div><${Toggle} checked=${st.bot_enabled} onChange=${(v) => now({ bot_enabled: v }, v ? 'Autopilot is watching' : 'Autopilot paused')} /></div>
            <div class="pilot-row"><div><b>Automatic trading permission</b><span class="xs muted">When enabled, only sources marked Auto-trade can execute qualifying plans automatically. Otherwise, ask you before each trade.</span></div><${Seg} options=${[{ value: true, label: 'Auto-execute', icon: 'bolt' }, { value: false, label: 'Ask me first', icon: 'pan_tool' }]} value=${!!st.auto_execute} onChange=${(v) => now({ auto_execute: v }, v ? 'Plans will execute automatically' : 'Plans will wait for your approval')} /></div>
            <div class="pilot-row"><div><b>Trading mode</b><span class="xs muted">Paper = live prices, simulated fills. Live = real orders on Delta.</span></div><${Seg} class="modes" options=${[{ value: 'paper', label: 'Paper', class: 'm-paper' }, { value: 'live', label: 'Live', class: 'm-live' }]} value=${st.mode || 'paper'} onChange=${setMode} /></div>
            <div class="pilot-row"><div><b>Kill switch</b><span class="xs muted">Closes ARTHA’s trades and blocks new ones until released · your own Delta positions are not touched</span></div><button class=${`kill ${st.kill_switch ? 'on' : ''}`} onClick=${kill}><${Icon} name="power_settings_new" />${st.kill_switch ? 'HALTED — release' : 'KILL SWITCH'}</button></div>
          </div>
          <div class="panel-body" style="padding-top:0">
            ${st.mode === 'live'
              ? html`<div class=${`callout ${liveReady ? 'bad' : 'warn'}`}><${Icon} name=${liveReady ? 'local_fire_department' : 'lock'} /><span>${liveReady ? `LIVE: the autopilot is connected to Delta (${statuses.delta_env === 'testnet' ? 'demo account' : 'real account'}) and will send real orders.` : 'Live mode is selected, but live trading isn’t enabled on the autopilot server yet (see Setup → Self-hosting & server setup). Nothing real will be placed.'}${liveReady && statuses.live_stage === 'canary' && statuses.caps ? ` Canary stage: at most ${statuses.caps.maxPositions} position, $${statuses.caps.maxNotionalUsd} per trade, ${statuses.caps.maxLeverage}x, ${statuses.caps.maxRiskPct}% risk and ${statuses.caps.maxDailyLossPct}% daily loss — whatever these settings say.` : ''}</span></div>`
              : html`<div class="callout gold"><${Icon} name="verified_user" /><span>Paper mode — every decision is simulated against live Delta prices. Run it for a few weeks and check Performance before going live.</span></div>`}
            ${bare && html`<div class="callout bad mt-8" data-test="unprotected"><${Icon} name="gpp_maybe" /><span><b>No stop-loss on Delta</b> for ${bare.list}. ${bare.action}</span></div>`}
          </div>
        <//>
        <${StrategiesLink} s=${s} />
        <${RulesPanel} />
        <${Panel} title="How every post is handled" icon="account_tree"><div class="panel-body"><${Flow} /></div><//>
        <${Panel} title="Sources on X (optional)" icon="group" action=${html`<${Button} size="xs" icon="add" onClick=${() => setDraft((d) => ({ ...d, sources: [...d.sources, { handle: '', enabled: true, auto: false, weight: 1 }] }))}>Add<//>`}>
          <div class="panel-body col gap-8">
            ${draft.sources.length === 0 && html`<p class="small text2">No X accounts added (optional). Manual trading, risk checks, options hedges and price alerts all work without X. Tap <b>Add</b> only if you want Artha to read posts from X.</p>`}
            ${draft.sources.map((x, i) => html`<div class="src-edit" key=${i}>
              <div class="grow col gap-4"><div class="ig"><span class="prefix">@</span><input class="input mono" value=${x.handle} placeholder="handle" aria-invalid=${!!srcErr[i]} onInput=${(e) => { setSrc(i, { handle: e.currentTarget.value }); if (srcErr[i]) setSrcErr((m) => ({ ...m, [i]: '' })); }} aria-label="X handle" /></div>${srcErr[i] && html`<span class="field-error" role="alert">${srcErr[i]}</span>`}</div>
              <${Toggle} checked=${x.enabled !== false} onChange=${(v) => setSrc(i, { enabled: v })} label="Read" />
              <${Toggle} checked=${x.auto === true} onChange=${(v) => setSrc(i, { auto: v })} label="Auto-trade" />
              <button class="icon-btn" title="Remove" onClick=${() => setDraft((d) => ({ ...d, sources: d.sources.filter((_, j) => j !== i) }))}><${Icon} name="delete" /></button>
            </div>`)}
            <p class="xs faint">“Read” analyses every post. “Auto-trade” is an explicit per-source permission and works only when global Auto-execute and Autopilot are also on. Otherwise plans and trade updates wait for your approval.</p>
          </div>
        <//>
        <${Panel} title="Options protection" icon="shield">
          <div class="panel-body col gap-12">
            <${Toggle} checked=${draft.hedge.enabled} onChange=${(v) => setHedge('enabled', v)} label="Auto-buy a protective option for every BTC / ETH trade" />
            <div class="form2">
              <${Field} label="Budget per trade" hint="Max premium as % of equity"><div class="ig"><input class="input mono" type="number" step="0.05" min="0" max="5" value=${draft.hedge.budget_pct} onInput=${(e) => setHedge('budget_pct', e.currentTarget.value)} /><span class="suffix">%</span></div><//>
              <${Field} label="Strike"><select class="select" value=${draft.hedge.strike} onChange=${(e) => setHedge('strike', e.currentTarget.value)}><option value="stop">At my stop loss (cheap crash cover)</option><option value="atm">At the money (full cover, pricier)</option></select><//>
            </div>
            <p class="xs muted">Longs get a put, shorts get a call, on the nearest expiry at least 20 h out. The option is sold automatically when the futures position closes. Delta lists options for BTC and ETH only.</p>
          </div>
        <//>
        <${Panel} title="Price & news alerts" icon="notifications_active" action=${html`<${Button} size="xs" icon="campaign" onClick=${() => pushAlert({ kind: 'move', asset: 'BTC', direction: 'up', message: 'Test alert — this is how a sudden move looks', title: `test-${Date.now()}` })}>Test<//>`}>
          <div class="panel-body col gap-12">
            <${Toggle} checked=${draft.alerts.enabled} onChange=${(v) => setAlert('enabled', v)} label="Alert me about sudden moves, big candles and major news" />
            <div class="form2">
              <${Field} label="Sudden move" hint="Price change that triggers an alert…"><div class="ig"><input class="input mono" type="number" step="0.1" min="0.2" value=${draft.alerts.move_pct} onInput=${(e) => setAlert('move_pct', e.currentTarget.value)} /><span class="suffix">%</span></div><//>
              <${Field} label="…within" hint="Rolling window"><div class="ig"><input class="input mono" type="number" step="1" min="1" max="120" value=${draft.alerts.move_window_min} onInput=${(e) => setAlert('move_window_min', e.currentTarget.value)} /><span class="suffix">min</span></div><//>
              <${Field} label="Big candle" hint="Candle range vs its normal size (ATR)"><div class="ig"><input class="input mono" type="number" step="0.5" min="1.2" value=${draft.alerts.big_candle_atr} onInput=${(e) => setAlert('big_candle_atr', e.currentTarget.value)} /><span class="suffix">× ATR</span></div><//>
              <${Field} label="Candle timeframes"><div class="row wrap gap-6">${['5m', '15m', '1h', '4h'].map((tf) => { const on = (draft.alerts.timeframes || []).includes(tf); return html`<button class=${`chip ${on ? 'on' : ''}`} key=${tf} onClick=${() => setAlert('timeframes', on ? draft.alerts.timeframes.filter((x) => x !== tf) : [...(draft.alerts.timeframes || []), tf])}>${tf}</button>`; })}</div><//>
            </div>
            <div class="row wrap gap-16">
              <${Toggle} checked=${draft.alerts.news} onChange=${(v) => setAlert('news', v)} label="High-impact news" />
              <${Toggle} checked=${draft.alerts.sound} onChange=${(v) => setAlert('sound', v)} label="Sound" />
              <${Toggle} checked=${draft.alerts.browser} onChange=${async (v) => { if (v) { try { await requestNotifications(); } catch (e) { toast(e.message, { tone: 'bad' }); return; } } setAlert('browser', v); }} label="Browser notifications" />
              <${Toggle} checked=${draft.alerts.telegram} onChange=${(v) => setAlert('telegram', v)} label="Telegram (24/7)" />
            </div>
            <div class="pa-section">
              <div class="row gap-8" style="justify-content:space-between"><b class="small">Your price alerts</b><${Button} size="xs" icon="add_alert" onClick=${() => openPriceAlert(s.selected)}>Add<//></div>
              <${PriceAlertList} />
            </div>
            <p class="xs muted">The website alerts you while it is open (toast, sound, system notification). The autopilot server watches the same rules around the clock and sends them to Telegram — even when your laptop is closed.</p>
          </div>
        <//>
      </div>
      <div class="s5 stack">
        ${GROUPS.map((g) => html`<${Panel} title=${g.title} icon=${g.icon} key=${g.title}>
          <div class="panel-body risk-grid">${g.fields.map((f) => html`<${RiskField} key=${f.key} f=${f} value=${draft.risk[f.key]} onChange=${(v) => setRisk(f.key, v)} />`)}</div>
        <//>`)}
        <${Panel} title="Alerts & Artha sync" icon="notifications_active">
          <div class="panel-body col gap-12">
            <${Field} label="Telegram chat id" hint="Message your bot, then get the id from @userinfobot. Needs TELEGRAM_BOT_TOKEN on the worker."><input class="input mono" value=${draft.telegram_chat_id} placeholder="e.g. 123456789" onInput=${(e) => setDraft((d) => ({ ...d, telegram_chat_id: e.currentTarget.value }))} /><//>
            <${Toggle} checked=${draft.sync_to_artha} onChange=${(v) => setDraft((d) => ({ ...d, sync_to_artha: v }))} label="Show live trading equity in Artha’s net worth" />
            <${Field} label="USD → INR rate" hint="Used for the Artha portfolio value"><div class="ig"><input class="input mono" type="number" step="0.1" value=${draft.fx_usd_inr} onInput=${(e) => setDraft((d) => ({ ...d, fx_usd_inr: e.currentTarget.value }))} /><span class="suffix">₹</span></div><//>
          </div>
        <//>
      </div>
    </div>
    ${dirty && html`<div class="save-bar"><${Icon} name="edit_note" /><span class="grow">You have unsaved changes</span><${Button} variant="ghost" onClick=${() => setDraft(clone(base))}>Discard<//><${Button} variant="primary" icon="check" loading=${saving} onClick=${save}>Save changes<//></div>`}
  </div>`;
}
