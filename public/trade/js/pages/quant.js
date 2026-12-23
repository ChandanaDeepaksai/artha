// Quant lab: strategies the bot builds and tests by itself, then trades together as one book. Shows what they want right
// now, how they did on prices they had never seen, how each one is doing since it joined, and lets you test your own.
import { html, useState, useEffect, useMemo, useRef } from '../../../js/lib/ui.js';
import { useT, getT, prices, equityNow, saveQuant, saveSettings, runCommand, refreshQuant, confirmT, toast, workerOnline } from '../store.js';
import { Panel, Seg, Icon, Badge, Button, Toggle, Coin, Field, Pnl, timeAgo } from '../kit.js';
import { askAssistant } from '../../../js/components/assistant.js';
import { LC, baseOptions } from '../components/chart.js';
import { chartColors, alpha } from '../theme.js';
import { ASSETS, MARKETS, fmtPrice, fmtPct } from '../core/markets.js';
import { unrealizedPnl } from '../core/paper.js';
import { mergeRisk } from '../core/risk.js';
import { FAMILIES, BANDS, SPEED, familyById, specKey, specText, specTitle, familySpec } from '../core/quant/strategies.js';
import { normalizeQuant, roster, quantRisk, LONG_RUN_DAYS, LIVE_NEEDS, TRIAL_DAYS, MAX_STRATEGIES, QUANT_MIGRATION } from '../core/quant/settings.js';
import { planMoves, isStrategy } from '../core/quant/trader.js';
import { lastClose } from '../core/quant/desk.js';
import { STEP, HOUR } from '../core/quant/panel.js';
import { TESTED } from '../core/quant/library-data.js';
import { quantJob } from '../quant-client.js';

const DAY = 86400;
const RISKS = [[0.5, 'Careful'], [1, 'Normal'], [2, 'Bold']];
const FALL_FOR = { 0.5: 10, 1: 15, 2: 25 }; // suggested stop-trading fall per risk level: about twice the worst test
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthYear = (t) => { const d = new Date(t * 1000); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const pct = (v, dp = 1, sign = true) => (v == null || !Number.isFinite(v) ? '—' : fmtPct(v, dp, sign));
const fall = (v) => (v == null ? '—' : v < 0.0005 ? '0%' : `\u2212${(v * 100).toFixed(1)}%`);
const tone = (v) => (v > 0.0005 ? 'up' : v < -0.0005 ? 'down' : '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Votes for the page when the server hasn't sent any (never switched on, or offline): worked out here from public prices. */
let preview = null; // { bar, key, view, track }
function usePreview(need, quant) {
  const [st, setSt] = useState(preview);
  const [error, setError] = useState('');
  const key = JSON.stringify(quant.strategies);
  useEffect(() => {
    if (!need) return undefined;
    let alive = true;
    let timer = null;
    const go = async () => {
      const bar = lastClose(Date.now() / 1000);
      if (preview && preview.bar === bar && preview.key === key) { setSt(preview); } else {
        try {
          const r = await quantJob('assess', { quant, risk: mergeRisk(getT().settings && getT().settings.risk), since: Math.floor(Date.now() / 1000) });
          if (!r.late) preview = { bar, key, view: r.view, track: r.track };
          if (alive) { setError(r.late ? 'Waiting for the newest prices' : ''); if (!r.late) setSt(preview); }
        } catch (e) { if (alive) setError(e.message); }
      }
      if (alive) timer = setTimeout(go, 60000);
    };
    go();
    return () => { alive = false; clearTimeout(timer); };
  }, [need, key]);
  return { data: st, error };
}

/** The clock moves the countdown; nothing else on the page depends on it. */
function useMinute() {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((x) => x + 1), 20000); return () => clearInterval(t); }, []);
}

function VoteBar({ v, big }) {
  const w = Math.min(100, Math.abs(v) * 100) / 2;
  const label = Math.abs(v) < 0.005 ? 'no vote' : `${v > 0 ? 'long' : 'short'} ${Math.round(Math.abs(v) * 100)}%`;
  return html`<span class=${`q-vote ${big ? 'big' : ''}`} role="img" aria-label=${`Vote: ${label}`}><i class=${v >= 0 ? 'up' : 'down'} style=${v >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`}></i><u></u></span>`;
}

// ------------------------------------------------------------------------------------------------ controls

function Controls({ s, quant, state, live }) {
  const [busy, setBusy] = useState('');
  const st = s.settings || {};
  const risk = mergeRisk(st.risk);
  const demo = s.mode === 'demo';
  const open = s.plans.filter((p) => isStrategy(p) && p.status === 'open');
  const used = quantRisk(quant, risk);
  const trial = state.trial;
  useMinute();
  const save = async (patch, msg) => { setBusy('save'); try { await saveQuant(patch); if (msg) toast(msg, { tone: 'good' }); } catch (e) { toast(e.message, { tone: 'bad', duration: 9000 }); } finally { setBusy(''); } };
  const command = async (type, msg) => { setBusy(type); try { await runCommand(type, {}, { success: msg }); await refreshQuant(); } catch { /* toast */ } finally { setBusy(''); } };
  const next = lastClose(Date.now() / 1000) + STEP * HOUR;
  const mins = Math.max(0, Math.round((next - Date.now() / 1000) / 60));
  const when = new Date(next * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const status = state.paused ? ['pause', 'Paused', state.paused.why, 'warn']
    : !quant.on ? ['visibility', 'Watching only', 'The strategies vote below, but nothing is traded.', '']
      : st.kill_switch ? ['power_settings_new', 'Stopped by the kill switch', 'Release it to trade again.', 'bad']
        : !st.bot_enabled ? ['pause', 'Waiting for Autopilot', 'Autopilot is paused, so no new trades are opened.', 'warn']
          : st.mode !== 'live' ? ['description', 'Trading on paper', 'Live prices, practice money.', 'good']
            : quant.live && trial && trial.ok ? ['local_fire_department', 'Trading with real money', 'Orders go to Delta, inside your risk limits.', 'bad']
              : ['visibility', 'Watching only', quant.live ? 'Live mode is on, but the paper trial isn’t finished yet.' : 'Live mode is on, but you haven’t approved the strategies for real money.', 'warn'];

  async function approve() {
    if (!(await confirmT({
      title: 'Approve the strategies for real money?', danger: true, requireText: 'LIVE', confirmLabel: 'Approve',
      body: `When Trading mode is set to Live, the bot will send real orders to Delta for these strategies.\n\nIn tests about half of the months lost money, and the largest fall at ${TESTED.risk[used] ? used : 1}% risk was ${fall((TESTED.risk[used] || TESTED.risk[1]).dropAll)}. Real results can be worse. Only approve money you can afford to lose.`,
    }))) return;
    save({ live: true }, 'Approved. Real orders start when Trading mode is Live');
  }
  async function raise() {
    if (!(await confirmT({ title: `Raise your risk per trade to ${quant.risk_pct}%?`, body: `This is the limit for every trade in the app, not only for the strategies. A trade that hits its stop would then cost up to ${quant.risk_pct}% of your account.`, confirmLabel: 'Raise the limit' }))) return;
    setBusy('raise');
    try { await saveSettings({ risk: { ...risk, risk_pct: quant.risk_pct } }); toast(`Risk per trade is now ${quant.risk_pct}%`, { tone: 'good' }); } catch (e) { toast(e.message, { tone: 'bad' }); } finally { setBusy(''); }
  }

  return html`<${Panel} class="q-control">
    <div class="q-status">
      <span class=${`q-status-ic ${status[3]}`}><${Icon} name=${status[0]} fill /></span>
      <div class="grow"><b data-test="quant-status">${status[1]}</b><span class="small text2">${status[2]}</span></div>
      <${Toggle} id="q-on" checked=${quant.on} onChange=${(v) => save({ on: v }, v ? (st.mode === 'live' ? 'Strategies switched on' : 'Strategies are trading on paper') : 'Strategies switched off')} />
    </div>
    <div class="panel-body col gap-12">
      <label class="q-on-label small" for="q-on">Let the bot trade these strategies${quant.on ? html`<span class="muted"> · next check at ${when} (${mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`})</span>` : ''}</label>
      ${state.paused && html`<div class="row wrap gap-8"><${Button} variant="primary" size="sm" icon="play_arrow" loading=${busy === 'quant_resume'} onClick=${() => command('quant_resume', 'Strategies resumed')}>Resume<//><span class="xs muted grow">Falls are counted afresh from now.</span></div>`}
      ${quant.on && !st.bot_enabled && !st.kill_switch && html`<div class="row"><${Button} size="sm" icon="smart_toy" onClick=${async () => { try { await saveSettings({ bot_enabled: true }); toast('Autopilot is on', { tone: 'good' }); } catch (e) { toast(e.message, { tone: 'bad' }); } }}>Turn on Autopilot<//></div>`}
      ${!quant.on && open.length > 0 && html`<div class="callout"><${Icon} name="info" /><span class="grow">${plural(open.length, 'strategy trade is', 'strategy trades are')} still open. The bot closes ${open.length === 1 ? 'it when its' : 'them when their'} signal ends. <button class="linkish" onClick=${() => command('quant_close', 'Strategy trades closed')}>Close ${open.length === 1 ? 'it' : 'them'} now</button></span></div>`}
      <div>
        <span class="q-label">Risk per trade</span>
        <${Seg} block options=${RISKS.map(([value, label]) => ({ value, label: html`${label}<small>${value}%</small>` }))} value=${quant.risk_pct} onChange=${(v) => save({ risk_pct: v, max_drop_pct: FALL_FOR[v] || quant.max_drop_pct })} class="q-risk" />
        <p class="xs muted mt-6">The share of your account lost if a full trade hits its stop.</p>
        ${used < quant.risk_pct && html`<div class="callout warn mt-8"><${Icon} name="info" /><span>Your account limit is ${risk.risk_pct}% per trade, so ${used}% is used. <button class="linkish" disabled=${busy === 'raise'} onClick=${raise}>Raise the limit to ${quant.risk_pct}%</button></span></div>`}
      </div>
      <${Field} label="Stop opening trades after a fall of" htmlFor="q-fall">
        <select id="q-fall" class="select" value=${String(quant.max_drop_pct)} onChange=${(e) => save({ max_drop_pct: Number(e.currentTarget.value) })}>${[...new Set([5, 10, 15, 20, 25, 35, quant.max_drop_pct])].sort((a, b) => a - b).map((v) => html`<option value=${String(v)}>${v}% from the best point</option>`)}</select>
      <//>
      <div class="q-trial">
        <div class="row between wrap gap-6"><span class="q-label">Before real money</span>${quant.live && html`<${Badge} tone="down" icon="check">Approved<//>`}</div>
        ${trial && quant.on ? html`<div class="q-need"><${Need} label="Days on paper" have=${trial.days} need=${trial.needDays} /><${Need} label="Trades finished" have=${trial.trades} need=${trial.needTrades} /></div>`
          : html`<p class="small text2">First ${LIVE_NEEDS.days} days and ${LIVE_NEEDS.trades} finished trades on paper. The server keeps count.</p>`}
        <div class="row wrap gap-8 mt-8">
          ${quant.live ? html`<${Button} size="sm" icon="undo" onClick=${() => save({ live: false }, 'Approval withdrawn')}>Withdraw approval<//>`
            : html`<${Button} size="sm" icon="lock" disabled=${demo || !(trial && trial.ok)} onClick=${approve}>Approve for real money<//>`}
          <span class="xs muted grow">${demo ? 'The demo trades on paper only.' : quant.live ? 'Only used while Trading mode is Live.' : trial && trial.ok ? 'The trial is finished. Look at the results first.' : 'Unlocks when the trial is finished.'}</span>
        </div>
      </div>
      ${live.error && html`<p class="field-error" role="alert">${live.error}</p>`}
    </div>
  <//>`;
}
function Need({ label, have, need }) {
  return html`<div><div class="row between xs"><span class="muted">${label}</span><b class="num">${Math.min(have, need)} of ${need}</b></div><div class="meter gold mt-4"><i style=${`width:${Math.min(100, (have / need) * 100)}%`}></i></div></div>`;
}

// ------------------------------------------------------------------------------------------------ what to expect

function Expect({ riskPct }) {
  const r = TESTED.risk[riskPct] || TESTED.risk[1];
  const known = TESTED.risk[riskPct] ? riskPct : 1;
  const worst = Math.min(...ASSETS.map((a) => TESTED.hold[a].total));
  return html`<${Panel} title="What to expect" icon="query_stats" class="q-expect">
    <div class="panel-body">
      <p class="small text2">Results on <b>${monthYear(TESTED.split)} – ${monthYear(TESTED.to - DAY)}</b>, two years the rules had never seen, after every fee and before tax, at ${known}% risk:</p>
      <div class="q-kpis">
        <div><b class=${`num ${tone(r.yearly)}`}>${pct(r.yearly)}</b><span>a year</span></div>
        <div><b class="num down">${fall(r.drop)}</b><span>worst fall</span></div>
        <div><b class="num">${Math.round(r.monthsUp * 100)}%</b><span>of months made money</span></div>
      </div>
      <p class="small text2">Holding the coins lost ${fall(-TESTED.hold.BTC.total).slice(1)} (Bitcoin) to ${fall(-worst).slice(1)} in the same time.</p>
      <div class="callout warn mt-12"><${Icon} name="warning" /><span><b>This is not a money machine.</b> ${Math.round((1 - r.monthsUp) * 100)}% of the months lost money, and 2025 as a whole earned about ${pct((TESTED.years.find((y) => y[0] === '2025') || [])[1], 0, false)} at 1% risk. If only half of the tested edge survives, about ${Math.round(TESTED.year.half.loss * 10)} in 10 years end in a loss. Never trade money you need.</span></div>
    </div>
  <//>`;
}

// ------------------------------------------------------------------------------------------------ right now

function CoinCard({ asset, c, text, plan, mark }) {
  const up = plan ? unrealizedPnl(plan, mark) : null;
  const names = c.votes.filter((v) => v.weight > 0).slice().sort((a, b) => Math.abs(b.vote) - Math.abs(a.vote));
  return html`<div class="q-coin" data-test="quant-coin">
    <div class="row gap-8"><${Coin} asset=${asset} size=${28} /><div class="grow"><b>${MARKETS[asset].name}</b><span class="xs muted num">${fmtPrice(asset, mark)}</span></div>
      ${plan ? html`<${Badge} tone=${plan.side === 'long' ? 'up' : 'down'} icon=${plan.side === 'long' ? 'north_east' : 'south_east'}>${plan.side}${plan.mode === 'live' ? ' · live' : ''}<//>` : html`<${Badge}>no trade<//>`}</div>
    <div><${VoteBar} v=${c.vote} big /><div class="q-scale xs muted"><span>short</span><b class=${`num ${tone(c.vote)}`}>${Math.abs(c.vote) < 0.005 ? '0%' : `${Math.round(Math.abs(c.vote) * 100)}%`}</b><span>long</span></div></div>
    <p class="small text2">${text}</p>
    ${plan && html`<div class="row between small"><span class="muted">Stop ${fmtPrice(asset, plan.stop_loss)}</span><${Pnl} value=${up} /></div>`}
    <details class="why"><summary>How each strategy votes</summary><ul class="q-votes">${names.map((v) => html`<li key=${v.id}><span>${familyById(v.id.split('-')[0]) ? familyById(v.id.split('-')[0]).name : v.id}</span><${VoteBar} v=${v.vote} /></li>`)}</ul></details>
  </div>`;
}

function Now({ s, quant, state, view, live, error, online }) {
  const px = prices();
  const texts = useMemo(() => {
    if (!view) return {};
    const q = state.paused ? { ...quant, on: false } : quant;
    return planMoves({ view: { ...view, at: Math.max(view.at, lastClose(Date.now() / 1000)) }, quant: q, settings: s.settings || {}, plans: s.plans, prices: px, equity: equityNow(), liveReady: !!(state.trial && state.trial.ok) }).coins;
  }, [view, JSON.stringify(quant), s.plans, state.paused, JSON.stringify(s.settings && [s.settings.mode, s.settings.bot_enabled, s.settings.kill_switch, s.settings.auto_execute]), Object.keys(px).length]);
  return html`<${Panel} title="Right now" icon="bolt" action=${view && html`<span class="xs muted">prices to ${new Date(view.at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>`}>
    <div class="panel-body">
      ${!view ? html`<div class="q-wait" role="status">${error ? html`<${Icon} name="cloud_off" /><span>${error}</span>` : html`<span class="ms spin">progress_activity</span><span>Reading four hourly candles for all coins…</span>`}</div>`
        : html`<div class="q-coins">${ASSETS.map((a) => {
          const c = view.coins[a];
          if (!c) return null;
          const plan = s.plans.find((p) => isStrategy(p) && p.asset === a && p.status === 'open') || null;
          const said = live && c.now && c.now.text && online ? c.now.text : (texts[a] || {}).text;
          return html`<${CoinCard} key=${a} asset=${a} c=${c} plan=${plan} mark=${px[a] || c.close} text=${said || ''} />`;
        })}</div>`}
      <p class="xs muted mt-12">Each strategy votes between fully short and fully long. The bot trades a coin only when the average vote passes 20%, and a stronger vote means a bigger trade. Every trade carries a stop.${live && s.mode !== 'demo' ? '' : ' These votes were worked out in your browser from Delta’s prices.'}</p>
    </div>
  <//>`;
}

// ------------------------------------------------------------------------------------------------ tested results

function Curve() {
  const box = useRef(null);
  const { themeKey } = useT();
  const [btc, setBtc] = useState(false);
  useEffect(() => {
    const L = LC();
    if (!L || !box.current) return undefined;
    const c = chartColors();
    const chart = L.createChart(box.current, { ...baseOptions(L, c), rightPriceScale: { borderVisible: false, mode: 1 }, timeScale: { borderVisible: false, timeVisible: false, rightOffset: 2 }, handleScroll: false, handleScale: false });
    const T = TESTED.curve;
    const at = (i) => TESTED.from + i * T.step * DAY;
    const money = { type: 'custom', minMove: 0.01, formatter: (v) => `$${Math.round(v * 100).toLocaleString('en-US')}` };
    const cut = T.book.findIndex((_, i) => at(i) >= TESTED.split);
    if (btc) chart.addSeries(L.LineSeries, { color: c.warn, lineWidth: 1, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false, priceFormat: money, title: 'Bitcoin' }).setData(T.btc.map((v, i) => ({ time: at(i), value: v })));
    const add = (from, to, o) => chart.addSeries(L.AreaSeries, { lineWidth: 2, priceLineVisible: false, priceFormat: money, ...o }).setData(T.book.slice(from, to).map((v, i) => ({ time: at(from + i), value: v })));
    add(0, cut + 1, { lineColor: c.muted, topColor: alpha(c.muted, 0.14), bottomColor: alpha(c.muted, 0), lastValueVisible: false, crosshairMarkerVisible: false });
    add(cut, T.book.length, { lineColor: c.accent, topColor: alpha(c.accent, 0.28), bottomColor: alpha(c.accent, 0), title: 'Strategies' });
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [themeKey, btc]);
  const max = Math.max(...TESTED.years.map((y) => Math.abs(y[1])));
  const b = TESTED.book;
  const btcAll = TESTED.curve.btc[TESTED.curve.btc.length - 1] - 1;
  return html`<${Panel} title="How $100 did in tests" icon="show_chart" action=${html`<${Toggle} id="q-btc" checked=${btc} onChange=${setBtc} label="vs Bitcoin" />`}>
    <div class="panel-body">
      <div class="q-legend xs"><span><i class="old"></i>${monthYear(TESTED.from)} – ${monthYear(TESTED.split - DAY)}: years used to choose the rules</span><span><i class="new"></i>Since ${monthYear(TESTED.split)}: never seen before</span></div>
      <div class="q-chart" ref=${box} role="img" aria-label=${`$100 in July 2020 became $${Math.round((1 + b.all.total) * 100)} in ${monthYear(TESTED.to)}`}></div>
      <div class="q-years">${TESTED.years.map(([y, v]) => html`<div key=${y} class=${Number(y) >= 2025 ? 'new' : ''}><span class="q-ybar"><i class=${v >= 0 ? 'up' : 'down'} style=${`height:${Math.max(3, (Math.abs(v) / max) * 100)}%`}></i></span><b class=${`num ${tone(v)}`}>${pct(v, 0)}</b><span class="xs muted">${y === '2020' ? 'Jul–Dec 2020' : y}</span></div>`)}</div>
      <p class="small text2 mt-12">At 1% risk, all fees and funding included. ${btc ? html`Bitcoin itself made ${pct(btcAll, 0)} over the six years, but fell as much as 77% on the way; the strategies’ worst fall was ${fall(b.all.drop)}. ` : ''}The longest wait for a new high was ${Math.round(b.all.under / 30)} months. ${b.all.trades} trades, ${Math.round(b.all.wins * 100)}% of them winners: the wins are larger than the losses.</p>
      <details class="why"><summary>How this was checked</summary><ul>
        <li>The rules were fixed on the first four and a half years. Then they ran once on the last two, with nothing changed.</li>
        <li>With every cost doubled those two years still made ${pct(b.twice)} a year. On Delta’s own prices the result is the same (${pct(b.delta.yearly)}).</li>
        <li>On eight other coins that were never used: ${pct(b.strange.yearly)} a year, weaker but positive.</li>
        <li>On 36 made-up markets without any pattern, 2 of 324 ideas passed the checks.</li>
        <li>Past results don’t promise future ones. Everything can be repeated with <code>node scripts/quant-research.mjs</code>.</li>
      </ul></details>
    </div>
  <//>`;
}

// ------------------------------------------------------------------------------------------------ strategies

const STATE = { voting: ['up', 'how_to_vote', 'Votes'], trial: ['blue', 'hourglass_top', 'On trial'], paused: ['down', 'pause', 'Lost its vote'], off: ['', 'do_not_disturb_on', 'Off'] };

function Spark({ data }) {
  if (!data || data.length < 3) return null;
  const min = Math.min(1, ...data);
  const max = Math.max(1, ...data);
  const y = (v) => 30 - ((v - min) / Math.max(1e-6, max - min)) * 28 - 1;
  const d = data.map((v, i) => `${i ? 'L' : 'M'}${((i / (data.length - 1)) * 120).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  return html`<svg class=${`q-spark ${data[data.length - 1] >= 1 ? 'up' : 'down'}`} viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true"><path class="base" d=${`M0 ${y(1).toFixed(1)}H120`} /><path d=${d} /></svg>`;
}

function StrategyRow({ s, t, onToggle, onRemove, onVote, report }) {
  const [open, setOpen] = useState(false);
  const fam = familyById(s.spec.f);
  const whole = specKey(familySpec(s.spec.f)) === s.key;
  const R = whole ? TESTED.families[s.spec.f] : null;
  const [tn, ic, label] = STATE[s.state];
  const now = Date.now() / 1000;
  const day = s.state === 'trial' ? Math.max(1, Math.ceil((now - (s.since || now)) / DAY)) : 0;
  return html`<div class=${`q-strat ${s.state} ${open ? 'open' : ''}`} data-test="quant-strategy">
    <div class="q-strat-top">
      <button class="q-strat-main" onClick=${() => setOpen(!open)} aria-expanded=${open}>
        <span class="q-ic"><${Icon} name=${fam.icon} /></span>
        <span class="grow"><b>${specTitle(s.spec)}</b><span class="small text2">${fam.idea}</span></span>
      </button>
      <div class="q-strat-side">
        <${Badge} tone=${tn} icon=${ic}>${label}${day ? ` · day ${Math.min(day, TRIAL_DAYS)} of ${TRIAL_DAYS}` : ''}<//>
        <${Toggle} checked=${s.on} onChange=${onToggle} id=${`q-${s.key}`} />
      </div>
    </div>
    <div class="q-strat-nums">
      ${R ? html`<div><span>Unseen years</span><b class=${`num ${tone(R.unseen.yearly)}`}>${pct(R.unseen.yearly)}<small> a year</small></b></div><div><span>Worst fall</span><b class="num">${fall(R.all.drop)}</b></div>`
        : s.test ? html`<div><span>Your test</span><b class=${`num ${tone(s.test.yearly)}`}>${pct(s.test.yearly)}<small> a year</small></b></div><div><span>Worst fall</span><b class="num">${fall(s.test.drop)}</b></div>` : ''}
      <div><span>${t && t.cut ? `Last ${plural(t.days, 'day')}` : `Since it joined${t ? ` (${plural(t.days, 'day')})` : ''}`}</span><b class=${`num ${t ? tone(t.result) : ''}`}>${t && t.days > 0 ? pct(t.result) : '—'}</b></div>
      ${t && t.days > 2 ? html`<${Spark} data=${t.curve} />` : html`<span></span>`}
    </div>
    ${s.state === 'paused' && t && html`<div class="callout bad"><${Icon} name="info" /><span>${t.why}.</span></div>`}
    ${open && html`<div class="q-strat-more">
      <p class="small text2">${specText(s.spec)}</p>
      ${R && html`<p class="small text2">2020–2024: ${pct(R.chosen.yearly)} a year. Since 2025: ${pct(R.unseen.yearly)} a year, worst fall ${fall(R.unseen.drop)}.</p>`}
      ${t && html`<p class="small"><b>Health:</b> ${t.why}.</p>`}
      ${report && html`<ul class="q-checks">${report.checks.map((c) => html`<li class=${c.ok ? 'ok' : 'no'}><${Icon} name=${c.ok ? 'check_circle' : 'cancel'} />${c.text}</li>`)}</ul>`}
      <div class="row wrap gap-8">
        ${s.state === 'trial' && html`<${Button} size="xs" icon="how_to_vote" onClick=${onVote}>Give it a vote now<//>`}
        ${s.from !== 'core' && html`<${Button} size="xs" icon="delete" onClick=${onRemove}>Remove<//>`}
        <${Button} size="xs" icon="auto_awesome" onClick=${() => askAssistant(`Explain the “${specTitle(s.spec)}” strategy in simple words. When does it make money and when does it lose?`)}>Explain<//>
      </div>
    </div>`}
  </div>`;
}

function Strategies({ quant, list, track, report }) {
  const save = async (strategies, msg) => { try { await saveQuant({ strategies }); if (msg) toast(msg, { tone: 'good' }); } catch (e) { toast(e.message, { tone: 'bad', duration: 9000 }); } };
  const change = (key, patch, msg) => save(quant.strategies.map((x) => (x.key === key ? { ...x, ...patch } : x)), msg);
  const voting = list.filter((x) => x.state === 'voting').length;
  return html`<${Panel} title="The strategies" icon="account_tree" action=${html`<span class="xs muted">${voting} of ${list.length} vote</span>`}>
    <div class="panel-body q-list">
      <p class="small text2">They always vote together. Which one does best changes from year to year, and nobody knows it beforehand.</p>
      ${list.map((s) => html`<${StrategyRow} key=${s.key} s=${s} t=${track[s.key]} report=${report && specKey(familySpec(s.spec.f)) === s.key ? report.families.find((f) => f.f === s.spec.f) : null}
        onToggle=${(v) => change(s.key, { on: v }, v ? `${specTitle(s.spec)} is on` : `${specTitle(s.spec)} is off`)}
        onVote=${() => change(s.key, { vote: true }, 'It votes from the next check')}
        onRemove=${() => save(quant.strategies.filter((x) => x.key !== s.key), 'Removed')} />`)}
      ${!list.length && html`<p class="small muted">No strategies in your list. Run a research run or build your own below.</p>`}
      <div class="q-auto">
        <${Toggle} id="q-pause" checked=${quant.auto_pause} onChange=${(v) => { saveQuant({ auto_pause: v }).catch((e) => toast(e.message, { tone: 'bad' })); }} label="Take the vote away from a strategy that stops working" />
        <${Toggle} id="q-add" checked=${quant.auto_add} onChange=${(v) => { saveQuant({ auto_add: v }).catch((e) => toast(e.message, { tone: 'bad' })); }} label="Let new ideas start a trial by themselves" />
      </div>
    </div>
  <//>`;
}

// ------------------------------------------------------------------------------------------------ research

const ASK = [['costs', 'Costs doubled', 'Costs'], ['steady', 'Steady', 'Steady'], ['chance', 'Not luck', 'Luck'], ['broad', 'Not one lucky setting', 'Broad']];

function Research({ s, state, research }) {
  const [busy, setBusy] = useState(false);
  const run = state.search && state.search.running ? state.search : null;
  const r = research && research.report;
  const demo = s.mode === 'demo';
  const can = demo || (workerOnline() && !!s.quant);
  async function go() {
    setBusy(true);
    try { const r = await runCommand('quant_research', {}); if (r && r.note) toast(r.note); await refreshQuant(); } catch { /* toast */ } finally { setBusy(false); }
  }
  return html`<${Panel} title="Finding new strategies" icon="science" action=${html`<${Button} size="xs" icon="play_arrow" loading=${busy || !!run} disabled=${!can} onClick=${go}>${run ? 'Running' : 'Run now'}<//>`}>
    <div class="panel-body">
      <p class="small text2">Once a month the bot builds <b>${TESTED.report.tested} strategies</b> from ${TESTED.report.rules} rules, tests each one on all prices it can get, and asks four questions about every idea. One “no” is enough to fail.${demo ? ' In the demo it uses Delta’s own prices, which start in 2024.' : ''}</p>
      ${run && html`<div class="mt-8" role="status"><div class="row between xs"><span class="muted">${run.text}</span><b class="num">${Math.round(((run.done || 0) / (run.total || 100)) * 100)}%</b></div><div class="meter gold mt-4"><i style=${`width:${((run.done || 0) / (run.total || 100)) * 100}%`}></i></div></div>`}
      ${state.search && state.search.error && html`<p class="field-error mt-8" role="alert">The last run failed: ${state.search.error}</p>`}
      ${!can && !run && html`<p class="xs muted mt-8">${s.quant ? 'Needs the autopilot server to be online.' : 'Switch the strategies on first; the server then runs it by itself.'}</p>`}
      ${r && html`<div class="tbl-wrap mt-12"><table class="tbl compact q-res"><thead><tr><th>Idea</th>${ASK.map(([id, l, short]) => html`<th key=${id} class="c"><span class="lg">${l}</span><span class="sm">${short}</span></th>`)}<th class="r lg">Result</th></tr></thead>
        <tbody>${r.families.slice().sort((a, b) => Number(b.pass) - Number(a.pass) || b.sharpe - a.sharpe).map((f) => html`<tr key=${f.f}><td><b>${(familyById(f.f) || { name: f.f }).name}</b><div class="xs muted num"><span class=${`sm ${f.pass ? 'up' : 'down'}`}>${f.pass ? 'Passed' : 'Failed'} · </span>${pct(f.yearly)} a year<span class="lg">, worst fall ${fall(f.drop)}</span></div></td>
          ${ASK.map(([id]) => { const c = f.checks.find((x) => x.id === id); return html`<td class="c" key=${id} title=${c ? c.text : ''}><${Icon} name=${c && c.ok ? 'check_circle' : 'cancel'} fill class=${c && c.ok ? 'up' : 'down'} title=${c ? c.text : ''} /></td>`; })}
          <td class="r lg"><${Badge} tone=${f.pass ? 'up' : ''}>${f.pass ? 'Passed' : 'Failed'}<//></td></tr>`)}</tbody></table></div>
      <p class="xs muted mt-8">${research.at ? `Last run ${timeAgo(new Date(research.at * 1000).toISOString())} ago` : 'Shipped with the app'} · ${Math.round(r.days / 36.5) / 10} years of prices (${r.source || 'public prices'}).${r.overfit != null ? ` Simply taking the best-looking strategy would have been a mistake ${Math.round(r.overfit * 100)}% of the time, so the bot never does that.` : ''}${r.days < LONG_RUN_DAYS ? ' A run on such a short history can add ideas, but it only takes a vote away from a strategy that loses money.' : ''}${r.note ? ` ${r.note}` : ''}</p>`}
    </div>
  <//>`;
}

// ------------------------------------------------------------------------------------------------ build your own

const SIDE = [['mix', 'Both, leaning long'], ['both', 'Both directions'], ['long', 'Only buy'], ['short', 'Only sell short']];
const CHECK = [['mix', 'Average of 50, 100, 200 days'], [0, 'None'], [50, 'Bitcoin 50-day average'], [100, 'Bitcoin 100-day average'], [200, 'Bitcoin 200-day average']];

function Builder({ quant }) {
  const [spec, setSpec] = useState({ f: 'trend', band: 'fast', side: 'long', mkt: 100 });
  const [st, setSt] = useState({});
  const fam = familyById(spec.f);
  const set = (patch) => { const n = { ...spec, ...patch }; if (familyById(n.f).neutral) { n.side = 'both'; n.mkt = 0; } setSpec(n); setSt({}); };
  const key = specKey(spec);
  const mine = quant.strategies.some((x) => x.key === key);
  const r = st.res;
  async function test() {
    setSt({ busy: true, p: { done: 0, total: 100, text: 'Starting' } });
    try {
      const res = await quantJob('test', { spec }, (p) => setSt((x) => (x.busy ? { ...x, p } : x)));
      setSt(res.ok ? { res } : { error: res.error });
    } catch (e) { setSt({ error: e.message }); }
  }
  async function add() {
    if (quant.strategies.length >= MAX_STRATEGIES) { toast(`You can keep up to ${MAX_STRATEGIES} strategies`, { tone: 'warn' }); return; }
    try {
      await saveQuant({ strategies: [...quant.strategies, { key, spec, on: true, from: 'you', since: Math.floor(Date.now() / 1000), test: { yearly: r.yearly, drop: r.drop, days: r.days } }] });
      toast(`Added. It is watched for ${TRIAL_DAYS} days before it gets a vote`, { tone: 'good' });
    } catch (e) { toast(e.message, { tone: 'bad', duration: 9000 }); }
  }
  const good = r && r.twice > 0 && r.stretches.up / r.stretches.of >= 0.6 && r.chance >= 0.95;
  const verdict = !r ? null : r.yearly <= 0 ? ['bad', 'cancel', 'It lost money'] : good ? ['good', 'check_circle', 'It held up'] : ['warn', 'help', 'Not convincing'];
  return html`<${Panel} title="Build your own" icon="tune">
    <div class=${`panel-body q-builder ${r ? 'done' : ''}`}><div class="col gap-12">
      <p class="small text2">Pick four things and test the idea on Delta’s real prices, with all fees.</p>
      <div class="q-build">
        <${Field} label="Idea" htmlFor="qb-f"><select id="qb-f" class="select" value=${spec.f} onChange=${(e) => set({ f: e.currentTarget.value })}>${FAMILIES.map((f) => html`<option value=${f.id}>${f.name}</option>`)}</select><//>
        <${Field} label="Speed" htmlFor="qb-b"><select id="qb-b" class="select" value=${spec.band} onChange=${(e) => set({ band: e.currentTarget.value })}>${BANDS.map((b) => html`<option value=${b}>${SPEED[b].charAt(0).toUpperCase()}${SPEED[b].slice(1)}</option>`)}</select><//>
        <${Field} label="Direction" htmlFor="qb-s"><select id="qb-s" class="select" value=${spec.side} disabled=${fam.neutral} onChange=${(e) => set({ side: e.currentTarget.value })}>${SIDE.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select><//>
        <${Field} label="Market check" htmlFor="qb-m"><select id="qb-m" class="select" value=${String(spec.mkt)} disabled=${fam.neutral} onChange=${(e) => set({ mkt: e.currentTarget.value === 'mix' ? 'mix' : Number(e.currentTarget.value) })}>${CHECK.map(([v, l]) => html`<option value=${String(v)}>${l}</option>`)}</select><//>
      </div>
      <p class="small text2 q-say">${specText(spec)}</p>
      <div class="row wrap gap-8">
        <${Button} variant="primary" icon="play_arrow" loading=${st.busy} onClick=${test}>Test it<//>
        ${st.busy && st.p && html`<span class="small muted" role="status">${st.p.text}… ${Math.round((st.p.done / st.p.total) * 100)}%</span>`}
      </div>
      ${st.error && html`<p class="field-error" role="alert">${st.error}</p>`}
      </div>
      ${r && html`<div class="q-result" data-test="quant-result">
        <div class="row gap-8"><${Icon} name=${verdict[1]} fill class=${`q-v ${verdict[0]}`} /><b>${verdict[2]}</b><span class="xs muted">${monthYear(r.from)} – ${monthYear(r.to)}</span></div>
        <div class="q-kpis"><div><b class=${`num ${tone(r.yearly)}`}>${pct(r.yearly)}</b><span>a year</span></div><div><b class="num down">${fall(r.drop)}</b><span>worst fall</span></div><div><b class="num">${r.trades}</b><span>trades, ${r.trades ? Math.round((r.wins / r.trades) * 100) : 0}% won</span></div></div>
        <${Spark} data=${r.curve} />
        <ul class="q-checks">
          <li class=${r.twice > 0 ? 'ok' : 'no'}><${Icon} name=${r.twice > 0 ? 'check_circle' : 'cancel'} />${r.twice > 0 ? 'Still makes money when every cost is doubled' : 'Loses money when costs are doubled'}</li>
          <li class=${r.stretches.up / r.stretches.of >= 0.6 ? 'ok' : 'no'}><${Icon} name=${r.stretches.up / r.stretches.of >= 0.6 ? 'check_circle' : 'cancel'} />Made money in ${r.stretches.up} of ${r.stretches.of} half-years</li>
          <li class=${r.chance >= 0.95 ? 'ok' : 'no'}><${Icon} name=${r.chance >= 0.95 ? 'check_circle' : 'cancel'} />${r.chance >= 0.95 ? 'Unlikely to be luck' : `Could be luck (${Math.round((1 - r.chance) * 100)}% chance)`}</li>
        </ul>
        <p class="xs muted">Delta’s history is short. The more ideas you try, the more likely one looks good by chance, so a new one is only watched for ${TRIAL_DAYS} days first.</p>
        <${Button} size="sm" icon=${mine ? 'check' : 'add'} disabled=${mine} onClick=${add}>${mine ? 'Already in your list' : 'Add it on trial'}<//>
      </div>`}
    </div>
  <//>`;
}

// ------------------------------------------------------------------------------------------------ since switched on

function Record({ s, quant, track, state }) {
  const b = track.book;
  const real = state.real;
  if (!quant.on || !b || b.days < 1) return null;
  const closed = s.plans.filter((p) => isStrategy(p) && p.status === 'closed' && (p.mode || 'paper') === ((s.settings && s.settings.mode) || 'paper'));
  const pnl = closed.reduce((a, p) => a + (Number(p.realized_pnl) || 0), 0);
  return html`<${Panel} title="Since you switched them on" icon="history">
    <div class="panel-body q-record">
      <div><span>Following the votes exactly (${b.cut ? 'last ' : ''}${plural(b.days, 'day')})</span><b class=${`num ${tone(b.result)}`}>${pct(b.result)}</b><small>${plural(b.trades, 'trade')}, worst fall ${fall(b.drop)}</small></div>
      <div><span>${s.settings.mode === 'live' ? 'Real trades' : 'Paper trades'} finished</span><b class="num"><${Pnl} value=${real ? real.pnl : pnl} /></b><small>${plural(real ? real.trades : closed.length, 'trade')}, ${real && real.trades ? Math.round((real.wins / real.trades) * 100) : 0}% won</small></div>
      <${Spark} data=${b.curve} />
    </div>
  <//>`;
}

export default function Quant() {
  const s = useT();
  const quant = normalizeQuant(s.settings && s.settings.quant);
  const row = s.quant;
  const online = workerOnline();
  const fresh = !!(row && row.view && Date.now() / 1000 - row.view.at < 5.5 * HOUR);
  const { data, error } = usePreview(!fresh && s.mode !== 'demo', quant);
  useEffect(() => { if (s.mode !== 'cloud') return undefined; refreshQuant(); const t = setInterval(refreshQuant, 20000); return () => clearInterval(t); }, [s.mode]);
  const view = fresh ? row.view : data ? data.view : null;
  const state = (row && row.state) || {};
  const track = (row && row.track) || {};
  const research = (row && row.research) || { at: Date.parse(TESTED.made) / 1000, report: TESTED.report };
  const list = roster(quant, { verdicts: track, now: Date.now() / 1000 });
  const statusMsg = s.wstate && s.wstate.statuses && s.wstate.statuses.quant && s.wstate.statuses.quant.ok === false ? s.wstate.statuses.quant.message : state.error || '';
  return html`<div class="quant">
    <div class="page-head"><div><h1 class="page-title">Quant lab</h1><p class="page-sub">Strategies the bot builds and tests by itself, then trades together.</p></div>
      <${Button} size="sm" icon="auto_awesome" onClick=${() => askAssistant('What do the Quant lab strategies want to do right now, and why?')}>Ask Trade AI<//></div>
    ${s.quantMissing && html`<div class="callout warn"><${Icon} name="database" /><span>One step is missing: run <code>${QUANT_MIGRATION}</code> in the Supabase SQL editor and restart the autopilot server. Until then you can look around and test ideas, but nothing is traded.</span></div>`}
    <div class="grid">
      <div class="s5 stack"><${Controls} s=${s} quant=${quant} state=${state} live=${{ error: statusMsg }} /></div>
      <div class="s7 stack"><${Expect} riskPct=${quantRisk(quant, mergeRisk(s.settings && s.settings.risk))} /><${Record} s=${s} quant=${quant} track=${track} state=${state} /></div>
    </div>
    <${Now} s=${s} quant=${quant} state=${state} view=${view} live=${fresh} error=${error || (s.mode === 'demo' && state.error)} online=${online} />
    <${Curve} />
    <div class="grid">
      <div class="s7 stack"><${Strategies} quant=${quant} list=${list} track=${track} report=${research.report} /></div>
      <div class="s5 stack"><${Research} s=${s} state=${state} research=${research} /></div>
    </div>
    <${Builder} quant=${quant} />
    <p class="xs muted q-foot">Not investment advice. Leveraged futures can lose money quickly, also with a tested strategy.</p>
  </div>`;
}
