// Signals: every post from your sources, analysed, with the bot's decision and one-click actions.
import { html, useState, useMemo } from '../../../js/lib/ui.js';
import { useT, runCommand, toast } from '../store.js';
import { Panel, Seg, Icon, Badge, Button, Empty, Pnl, timeAgo } from '../kit.js';
import { LevelChips, PlanActions, STATUS_TONE, statusLabel } from '../components/tables.js';
import { tradeStats, sourceLabel } from '../core/stats.js';
import { planSummary, describeAction } from '../core/engine.js';
import { confluence } from '../core/indicators.js';
import { fetchCandles, syntheticCandles } from '../market.js';
import { MARKETS, fmtUsd } from '../core/markets.js';

export const DECISION = {
  plan_created: ['Executed', 'up', 'bolt'],
  pending_approval: ['Needs approval', 'amber', 'pending'],
  blocked: ['Blocked by risk rules', 'down', 'block'],
  update_applied: ['Update applied', 'blue', 'edit'],
  update_pending: ['Update suggested', 'amber', 'edit_note'],
  commentary: ['Commentary', '', 'chat'],
  ignored: ['Ignored', '', 'do_not_disturb_on'],
  stale: ['Too old — not traded', '', 'history'],
};
export function sentimentOf(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'string') return { label: v, tone: v === 'bullish' ? 'up' : v === 'bearish' ? 'down' : '' };
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const label = n > 0.2 ? 'bullish' : n < -0.2 ? 'bearish' : 'neutral';
  return { label: `${label} (${n > 0 ? '+' : ''}${n.toFixed(2)})`, tone: n > 0.2 ? 'up' : n < -0.2 ? 'down' : '' };
}
const KIND = { trade_plan: ['Trade plan', 'gold'], update: ['Update', 'blue'], commentary: ['Commentary', ''], irrelevant: ['Not about trading', ''] };

function AnalysisBox({ a, plan, decision, conf }) {
  const k = KIND[a.kind] || [a.kind || '—', ''];
  const pct = Math.round((Number(a.confidence) || 0) * 100);
  const sent = sentimentOf(a.sentiment);
  if (a.kind === 'irrelevant') return html`<div class="analysis quiet"><span class="xs muted">${a.summary || 'Not about trading'} · nothing to do</span></div>`;
  return html`<div class="analysis">
    <div class="row between wrap gap-8"><span class="sum">${a.summary || '—'}</span><${Badge} tone=${k[1]}>${k[0]}<//></div>
    ${a.kind === 'trade_plan' && html`<${LevelChips} a=${a} />`}
    ${a.kind === 'update' && a.update && html`<div class="levels">
      <span class="lvl"><em>ACTION</em>${String(a.update.action || '').replace(/_/g, ' ')}</span>
      ${a.update.value != null && html`<span class="lvl"><em>PRICE</em>${a.update.value}</span>`}
      ${a.update.percent != null && html`<span class="lvl"><em>SIZE</em>${a.update.percent}%</span>`}
      ${a.symbol && html`<span class="lvl"><em>MARKET</em>${a.symbol}</span>`}
      ${plan && html`<span class="lvl en"><em>PLAN</em>${plan.side} ${plan.asset}</span>`}
    </div>`}
    <div class="row gap-12 mt-8 wrap xs muted">
      <span class="row gap-6">Confidence <span class="meter gold" style="width:70px"><i style=${`width:${pct}%`}></i></span><b class="text2 num">${pct}%</b></span>
      ${sent && html`<span>Sentiment <b class=${sent.tone}>${sent.label}</b></span>`}
      ${a.timeframe && html`<span>Timeframe <b class="text2">${a.timeframe}</b></span>`}
      ${a.symbol && a.supported === false && html`<span class="down">${a.symbol} isn't tradable on your Delta setup</span>`}
    </div>
    ${conf && html`<div class="conf-mini mt-8">
      <div class="row between xs"><span class="muted">Technical confluence (15m) for a ${a.side}</span><b class=${conf.pct >= 60 ? 'up' : conf.pct <= 35 ? 'down' : 'gold'}>${conf.score}/${conf.max} checks</b></div>
      <div class="meter mt-4"><i style=${`width:${conf.pct}%`}></i></div>
      <div class="row wrap gap-6 mt-8">${conf.checks.filter((c) => c.pass !== null).map((c) => html`<span class=${`chip ${c.pass ? 'on' : ''}`} title=${c.detail}>${c.pass ? '✓' : '✗'} ${c.label}</span>`)}</div>
    </div>`}
    ${(a.issues || []).length > 0 && html`<div class="callout warn mt-8"><${Icon} name="warning" /><span>${a.issues.join(' · ')}</span></div>`}
    ${plan && decision === 'blocked' && (plan.blockers || []).length > 0 && html`<div class="callout bad mt-8"><${Icon} name="block" /><span>${plan.blockers.join(' · ')}</span></div>`}
    ${(a.reasons || []).length > 0 && html`<details class="why mt-8"><summary>How it was read</summary><ul>${a.reasons.map((r) => html`<li>${r}</li>`)}</ul></details>`}
  </div>`;
}

function TweetCard({ t, plan }) {
  const a = t.analysis || {};
  const [d0, d1, d2] = DECISION[t.decision] || [t.decision || '—', '', 'info'];
  const sim = String(t.tweet_id || '').startsWith('sim-');
  return html`<article class="tweet">
    <div class="avatar">${String(t.author || '?').replace(/^demo_/, '').slice(0, 2).toUpperCase()}</div>
    <div style="min-width:0">
      <div class="who">
        <b>@${t.author}</b><span class="xs muted">${timeAgo(t.tweet_at || t.created_at)} ago</span>
        ${sim && html`<${Badge} tone="violet">simulated<//>`}
        <span class="grow"></span>
        <${Badge} tone=${d1} icon=${d2}>${d0}<//>
        ${t.url && t.url !== '#' && html`<a class="icon-btn" href=${t.url} target="_blank" rel="noopener noreferrer" title="Open on X"><${Icon} name="open_in_new" /></a>`}
      </div>
      <div class="body">${t.text}</div>
      <${AnalysisBox} a=${a} plan=${plan} decision=${t.decision} />
      ${plan && html`<div class="row between mt-8 wrap gap-8">
        <span class="xs muted row gap-6">Plan <${Badge} tone=${STATUS_TONE[plan.status]}>${statusLabel(plan.status)}<//>${plan.size_contracts ? html`<span>${plan.size_contracts} contracts · risk ${fmtUsd(plan.risk_usd || 0)}</span>` : ''}${Number(plan.realized_pnl) ? html`<${Pnl} value=${plan.realized_pnl} />` : ''}</span>
        <${PlanActions} plan=${plan} compact />
      </div>`}
    </div>
  </article>`;
}

function Pending() {
  const s = useT();
  const list = s.plans.filter((p) => p.status === 'pending_approval' || p.pending_update);
  if (!list.length) return null;
  return html`<${Panel} title="Waiting for you" icon="pending_actions" class="glow-amber">
    ${list.map((p) => html`<div class="pend-row" key=${p.id}>
      <div class="grow" style="min-width:0">
        <div class="mono small truncate">${p.pending_update ? describeAction(p.pending_update, p) : planSummary(p)}</div>
        <div class="xs muted truncate">${p.author ? `@${p.author}` : sourceLabel(p.source)} · ${timeAgo(p.created_at)} ago${p.notes ? ` · ${p.notes}` : ''}</div>
      </div>
      <${PlanActions} plan=${p} compact />
    </div>`)}
  <//>`;
}

function Sources({ stats }) {
  const s = useT();
  const srcs = (s.settings && s.settings.sources) || [];
  return html`<${Panel} title="Sources" icon="group" action=${html`<a class="btn btn-ghost btn-xs" href="#/bot">Manage</a>`}>
    ${srcs.length ? srcs.map((x) => {
      const g = stats.bySource[`@${x.handle}`] || { trades: 0, winRate: 0, pnl: 0 };
      const n = s.tweets.filter((t) => String(t.author || '').toLowerCase() === String(x.handle).toLowerCase()).length;
      return html`<div class="src-row" key=${x.handle}>
        <div class="avatar sm">${String(x.handle).replace(/^demo_/, '').slice(0, 2).toUpperCase()}</div>
        <div class="grow" style="min-width:0">
          <div class="row gap-6"><b class="truncate">@${x.handle}</b>${x.enabled === false ? html`<${Badge}>paused<//>` : x.auto !== false ? html`<${Badge} tone="up">auto<//>` : html`<${Badge} tone="amber">approval<//>`}</div>
          <div class="xs muted truncate">${x.note || `${n} posts read`}</div>
        </div>
        <div class="right"><${Pnl} value=${g.pnl} dp=${0} /><div class="xs muted">${g.trades} trades · ${Math.round(g.winRate * 100)}% win</div></div>
      </div>`;
    }) : html`<${Empty} icon="person_add" title="No X sources (optional)">X accounts are optional. Add handles in Autopilot if you want automatic post tracking.<//>`}
  <//>`;
}

function Playground() {
  const s = useT();
  const srcs = ((s.settings && s.settings.sources) || []).map((x) => x.handle);
  const [text, setText] = useState('');
  const [author, setAuthor] = useState(srcs[0] || '');
  const [res, setRes] = useState(null);
  const [conf, setConf] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const live = s.settings && s.settings.mode === 'live';
  async function analyze() {
    if (!text.trim()) { setErr('Paste or type a post first'); return; }
    setBusy('a');
    setConf(null);
    try {
      const r = await runCommand('analyze_text', { text, author });
      setRes(r);
      const a = r && r.analysis;
      if (r && r.confluence) setConf(r.confluence);
      else if (a && a.kind === 'trade_plan' && MARKETS[a.symbol] && a.side) {
        const c = await fetchCandles(MARKETS[a.symbol].symbol, '15m', 220).catch(() => []);
        setConf(confluence(c.length ? c : syntheticCandles(a.symbol, '15m', 220), a.side));
      }
    } catch { /* toast shown */ } finally { setBusy(''); }
  }
  async function simulate() {
    if (!text.trim()) { setErr('Paste or type a post first'); return; }
    setBusy('s');
    try {
      const r = await runCommand('simulate_post', { text, author });
      const d = DECISION[r && r.decision];
      toast(`Simulated post → ${d ? d[0] : (r && r.decision) || 'done'}`, { tone: r && r.decision === 'blocked' ? 'warn' : 'good', icon: 'science' });
      setText('');
      setRes(null);
    } catch { /* toast shown */ } finally { setBusy(''); }
  }
  const examples = [
    'Long $BTC 59,200 – 59,400\nSL 58,600\nTP1 60,500 / TP2 61,800\n5x',
    'Move SL to entry on the BTC long',
    'Closing half of my ETH short here',
  ];
  return html`<${Panel} title="Test the analyser" icon="science">
    <div class="panel-body col gap-10">
      <textarea class="textarea" rows="4" aria-label="Post text" aria-invalid=${!!err} placeholder="Paste or type any post — trade plans, SL moves, cancels…" value=${text} onInput=${(e) => { setText(e.currentTarget.value); setErr(''); }}></textarea>
      ${err && html`<span class="field-error" role="alert">${err}</span>`}
      <div class="row wrap gap-6">${examples.map((x) => html`<button class="chip" onClick=${() => { setText(x); setErr(''); }}>${x.split('\n')[0]}</button>`)}</div>
      <div class="row gap-8">
        <select class="select" style="max-width:170px" value=${author} onChange=${(e) => setAuthor(e.currentTarget.value)} aria-label="Author">${srcs.length ? srcs.map((h) => html`<option value=${h}>@${h}</option>`) : html`<option value="">Any author</option>`}</select>
        <span class="grow"></span>
        <${Button} size="sm" icon="psychology" loading=${busy === 'a'} onClick=${analyze}>Analyse<//>
        <${Button} size="sm" variant="primary" icon="play_arrow" loading=${busy === 's'} disabled=${live} title=${live ? 'Switch to paper mode to simulate' : 'Feed it to the bot as if it was just posted (paper only)'} onClick=${simulate}>Simulate<//>
      </div>
      ${res && res.analysis && html`<${AnalysisBox} a=${res.analysis} conf=${conf} />`}
      <p class="xs faint">“Simulate” runs the full pipeline — analysis, risk checks, paper execution — so you can rehearse how the bot reacts. It is disabled in live mode.</p>
    </div>
  <//>`;
}

export default function Signals() {
  const s = useT();
  const [kind, setKind] = useState('all');
  const [who, setWho] = useState('all');
  const stats = useMemo(() => tradeStats(s.plans), [s.plans]);
  const byId = useMemo(() => Object.fromEntries(s.plans.map((p) => [p.id, p])), [s.plans]);
  const authors = [...new Set(s.tweets.map((t) => t.author))];
  const list = s.tweets.filter((t) => (kind === 'all' || (t.analysis && t.analysis.kind === kind)) && (who === 'all' || t.author === who));
  const xs = s.wstate && s.wstate.statuses && s.wstate.statuses.x;
  const xNotSet = !xs || xs.ok == null || /\bnot set\b|\bnot configured\b|\boptional\b|no x accounts/i.test(String(xs.message || ''));
  const xBad = s.mode !== 'demo' && !xNotSet && xs.ok === false;
  const feedLabel = s.mode === 'demo'
    ? 'Sample feed · a post every ~45s'
    : xNotSet
      ? 'X feed optional — not connected'
      : xs.message;
  return html`<div>
    <div class="page-head">
      <div><h1 class="page-title">Signals</h1><p class="page-sub">Optional X posts read by the analyser, plus a playground to test any trade idea.</p></div>
      <div class="row gap-8 wrap">
        <${Seg} options=${[{ value: 'all', label: 'All' }, { value: 'trade_plan', label: 'Trade plans' }, { value: 'update', label: 'Updates' }, { value: 'commentary', label: 'Commentary' }]} value=${kind} onChange=${setKind} />
        ${authors.length > 1 && html`<${Seg} options=${[{ value: 'all', label: 'Everyone' }, ...authors.map((a) => ({ value: a, label: `@${a}` }))]} value=${who} onChange=${setWho} />`}
      </div>
    </div>
    <div class="grid">
      <div class="s8"><div class="panel">
        <div class="panel-head"><h3><${Icon} name="dynamic_feed" />Live feed</h3><span class="row gap-6 xs muted"><span class=${`dot-live ${xBad ? 'bad' : (s.mode !== 'demo' && xNotSet) ? 'idle' : ''}`}></span>${feedLabel}</span></div>
        ${list.length ? list.map((t) => html`<${TweetCard} key=${t.id} t=${t} plan=${t.plan_id ? byId[t.plan_id] : null} />`)
          : html`<${Empty} icon="forum" title="No posts yet">${s.mode === 'demo' ? 'A sample post arrives every minute or so — or use “Send a sample post now”.' : xNotSet ? 'X (Twitter) API is optional. You can trade directly from Terminal or paste any idea in “Test the analyser” — or add an X token later in Setup.' : 'New posts from your sources appear here within seconds.'}<//>`}
      </div></div>
      <div class="s4 stack">
        <${Pending} />
        <${Sources} stats=${stats} />
        <${Playground} />
      </div>
    </div>
  </div>`;
}
