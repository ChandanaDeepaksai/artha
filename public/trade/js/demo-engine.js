// In-browser stand-in for the worker so the demo is fully alive: sample posts from fictional
// accounts are analysed, risk-checked and paper-traded against live Delta prices.
import { analyzeTweet } from './core/tweet-analyzer.js';
import { onTweet, buildPlan, ACTIVE_STATUSES, describeAction } from './core/engine.js';
import { paperStep, applyAction, unrealizedPnl } from './core/paper.js';
import { mergeRisk, checkPlan, DEFAULT_RISK } from './core/risk.js';
import { MARKETS, roundToTick } from './core/markets.js';
import { uuid } from '../../js/lib/util.js';
import { planHedge, makeHedge, hedgeMark, closeHedge, hedgeNeedsClose, wantsHedge, hedgePnl, syntheticChain, chainRows } from './core/hedge.js';
import { fetchChain } from './market.js';
import { normalizeRules, buildRuleContext, evaluateRules, ruleBlockers, applyRulesToDecision, ruleTz } from './core/rules.js';
import { isStrategy } from './core/quant/trader.js';
import { createDemoQuant } from './demo-quant.js';

const KEY = 'artha.trade.demo.v2';
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const SEEDP = { BTC: 59300, ETH: 1650, XRP: 0.94, SOL: 70.6 };

function fmt(asset, p) {
  const m = MARKETS[asset];
  const v = roundToTick(p, m.tick);
  return m.dp >= 3 ? v.toFixed(m.dp) : v.toLocaleString('en-US', { maximumFractionDigits: m.dp });
}

function seedHistory(nowMs) {
  // Deterministic sample history so the Performance page has something to show.
  const out = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const authors = ['demo_alpha', 'demo_alpha', 'demo_beta', null];
  for (let i = 26; i >= 1; i--) {
    const asset = ['BTC', 'ETH', 'SOL', 'XRP', 'BTC'][Math.floor(rnd() * 5)];
    const m = MARKETS[asset];
    const side = rnd() > 0.45 ? 'long' : 'short';
    const p = SEEDP[asset] * (1 + (rnd() - 0.5) * 0.12);
    const risk = 60 + rnd() * 50;
    const win = rnd() < 0.56;
    const r = win ? 0.6 + rnd() * 1.9 : -(0.4 + rnd() * 0.6);
    const pnl = round2(risk * r);
    const opened = new Date(nowMs - i * 26 * 3600e3 - rnd() * 6 * 3600e3).toISOString();
    const closed = new Date(Date.parse(opened) + (2 + rnd() * 20) * 3600e3).toISOString();
    const author = authors[Math.floor(rnd() * authors.length)];
    const stop = side === 'long' ? p * 0.985 : p * 1.015;
    out.push({
      id: uuid(), source: author ? 'tweet' : 'manual', author, tweet_id: null, asset, product_symbol: m.symbol, side,
      entry_type: 'market', entry_low: null, entry_high: null, stop_loss: roundToTick(stop, m.tick), take_profits: [roundToTick(side === 'long' ? p * 1.02 : p * 0.98, m.tick)],
      leverage: 5, size_contracts: 10, remaining: 0, risk_usd: round2(risk), confidence: 0.85, status: 'closed', mode: 'paper', blockers: [], orders: {},
      entry_fill: roundToTick(p, m.tick), exit_price: roundToTick(p * (1 + (side === 'long' ? 1 : -1) * r * 0.015), m.tick), tp_index: win ? 1 : 0,
      realized_pnl: pnl, fees: round2(Math.abs(pnl) * 0.04), fills: [{ type: win ? 'take_profit' : 'stop_loss', price: p, contracts: 10, pnl, at: closed }],
      close_reason: win ? 'take_profit' : 'stop_loss', opened_at: opened, closed_at: closed, created_at: opened, updated_at: closed,
    });
  }
  return out;
}

export function createDemoEngine({ getPrices, onUpdate, toast }) {
  const nowMs = Date.now();
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { saved = null; }
  const history = saved ? saved.plans : seedHistory(nowMs);
  const startEquity = 10000;
  const realizedHist = history.filter((p) => p.status === 'closed').reduce((a, p) => a + p.realized_pnl, 0);
  const s = saved || {
    settings: {
      user_id: 'demo', bot_enabled: true, mode: 'paper', auto_execute: true, kill_switch: false, fx_usd_inr: 88, sync_to_artha: true,
      sources: [
        { handle: 'demo_alpha', enabled: true, auto: true, weight: 1, note: 'sample account · auto-trades' },
        { handle: 'demo_beta', enabled: true, auto: false, weight: 1, note: 'sample account · asks first' },
      ],
      risk: { ...DEFAULT_RISK, max_positions: 6, min_confidence: 0.6 },
      quant: { on: true },
      hedge: { enabled: true, budget_pct: 0.75, strike: 'stop' },
      alerts: { enabled: true, move_pct: 1, move_window_min: 5, big_candle_atr: 2.5, timeframes: ['5m', '1h'], news: true, sound: true, browser: false, telegram: true },
      paper_equity: round2(startEquity + realizedHist), paper_start_equity: startEquity,
    },
    plans: history,
    tweets: [],
    events: [{ id: uuid(), kind: 'info', message: 'Demo engine started — sample posts from fictional accounts, paper trading on live prices', created_at: new Date().toISOString() }],
  };
  s.settings.risk = mergeRisk(s.settings.risk);
  if (!s.settings.quant) s.settings.quant = { on: true }; // demos saved before the Quant lab existed
  let script = 0;
  let nextTweetAt = Date.now() + 2500;
  const startedAt = Date.now();
  let lastPx = {};
  let timer = null;

  const iso = () => new Date().toISOString();
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify({ settings: s.settings, plans: s.plans.slice(0, 300), tweets: s.tweets.slice(0, 80), events: s.events.slice(0, 120), quant: quant.saved() })); } catch { /* quota */ } };

  function equityCurve() {
    const closed = s.plans.filter((p) => p.status === 'closed' && p.closed_at).sort((a, b) => (a.closed_at < b.closed_at ? -1 : 1));
    const byDay = {};
    let eq = s.settings.paper_start_equity;
    for (const p of closed) { eq += Number(p.realized_pnl) || 0; byDay[p.closed_at.slice(0, 10)] = eq; }
    byDay[iso().slice(0, 10)] = round2(eq + unrealized());
    return Object.entries(byDay).map(([date, equity]) => ({ date, mode: 'paper', equity: round2(equity) }));
  }
  // Option chains for hedges: live from Delta when reachable, Black-Scholes model otherwise.
  const chains = {};
  async function refreshChains() {
    for (const a of ['BTC', 'ETH']) {
      try { const rows = await fetchChain(a); if (rows && rows.length) chains[a] = rows; } catch { /* offline → model */ }
    }
  }
  const chainOf = (a) => (chains[a] && chains[a].length ? chains[a] : syntheticChain(a, getPrices()[a] || SEEDP[a]));
  const hedgeOpenPnl = (p) => (p.hedge && p.hedge.status === 'open' ? hedgePnl(p.hedge, hedgeMark(p.hedge, { chain: chainOf(p.asset), spot: getPrices()[p.asset] })) : 0);
  const unrealized = () => s.plans.filter((p) => p.status === 'open').reduce((a, p) => a + unrealizedPnl(p, getPrices()[p.asset]) + hedgeOpenPnl(p), 0);

  function attachHedge(plan, force = false) {
    const chain = chainOf(plan.asset);
    const res = planHedge(plan, chain, { hedgeSettings: s.settings.hedge, equity: s.settings.paper_equity, force });
    if (res.skip) { event('risk', `Hedge skipped for ${plan.side} ${plan.asset}: ${res.skip}`, plan.id); if (force) throw new Error(res.skip); return plan; }
    const row = chainRows(chain).find((r) => r.symbol === res.suggestion.symbol);
    const hedge = makeHedge(res.suggestion, { asset: plan.asset, mode: 'paper', now: iso(), iv: row && row.iv });
    const next = { ...plan, hedge };
    upsert(next);
    event('order', `Hedge bought: ${hedge.contracts}× ${hedge.symbol} at ${hedge.entry_premium} (cost $${hedge.cost.toFixed(2)}) — ${res.suggestion.note}`, plan.id);
    return next;
  }
  function settleHedge(plan, reason) {
    const h = plan.hedge;
    const expired = Date.parse(h.expiry) <= Date.now();
    const exit = hedgeMark(h, { chain: expired ? null : chainOf(plan.asset), spot: getPrices()[plan.asset] });
    const { hedge, pnl } = closeHedge(h, exit, { now: iso(), reason: expired ? 'expired' : reason });
    const next = { ...plan, hedge, realized_pnl: round2((Number(plan.realized_pnl) || 0) + pnl), fills: [...(plan.fills || []), { type: 'hedge', price: hedge.exit_premium, contracts: h.contracts, pnl, at: iso() }] };
    upsert(next);
    s.settings.paper_equity = round2(s.settings.paper_equity + pnl);
    event('close', `Hedge ${h.symbol} ${expired ? 'settled at expiry' : 'sold'} at ${hedge.exit_premium} (${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USD)`, plan.id);
    return next;
  }
  function afterChange(prev, next) {
    let p = next;
    try {
      if (!isStrategy(p) && wantsHedge(prev, p, s.settings.hedge)) p = attachHedge(p);
      if (hedgeNeedsClose(p)) p = settleHedge(p, p.close_reason || 'position_closed');
    } catch (e) { event('error', `Hedge handling failed: ${e.message}`, next.id); }
    return p;
  }

  function wstate() {
    const px = getPrices();
    return {
      heartbeat_at: iso(), worker_version: 'demo', mode: 'paper',
      equity: round2(s.settings.paper_equity + unrealized()), unrealized: round2(unrealized()),
      realized_today: round2(s.plans.filter((p) => String(p.closed_at || '').startsWith(iso().slice(0, 10))).reduce((a, p) => a + (Number(p.realized_pnl) || 0), 0)),
      positions: s.plans.filter((p) => p.status === 'open').map((p) => ({ symbol: p.product_symbol, size: (p.side === 'long' ? 1 : -1) * p.remaining, entry: p.entry_fill, upnl: round2(unrealizedPnl(p, px[p.asset])), plan_id: p.id, paper: true })),
      orders: [],
      statuses: {
        x: { ok: true, message: 'Demo feed — sample posts from fictional accounts' },
        market: { ok: Object.keys(px).length > 0, message: 'Delta Exchange public market data' },
        delta: { ok: null, message: 'Paper trading in the demo — no real orders' },
        llm: { ok: null, message: 'Rules-based analyser in the demo' },
      },
    };
  }

  // The strategies (Quant lab) trade on paper here exactly as they do on the server.
  const quant = createDemoQuant({ settings: () => s.settings, plans: () => s.plans, prices: getPrices, equity: () => s.settings.paper_equity + unrealized(), run: (a) => run(a), upsert: (p) => upsert(p), event: (k, m, id) => event(k, m, id), push: () => push() }, s.quant);

  function push() {
    onUpdate({ settings: { ...s.settings }, plans: [...s.plans], tweets: [...s.tweets], events: [...s.events], equity: equityCurve(), wstate: wstate(), quant: quant.snapshot() });
  }

  function event(kind, message, planId = null) {
    s.events.unshift({ id: uuid(), kind, message, plan_id: planId, created_at: iso() });
    s.events = s.events.slice(0, 150);
  }

  function upsert(plan) {
    const i = s.plans.findIndex((p) => p.id === plan.id);
    if (i >= 0) s.plans[i] = plan; else s.plans.unshift(plan);
  }

  // Your trading rules, exactly as the worker applies them (see core/rules.js).
  const rulesCtx = (excludeId = null) => buildRuleContext({ plans: s.plans, nowMs: Date.now(), tz: ruleTz(s.settings), mode: 'paper', excludeId, prices: getPrices() });
  function ruleIssues(plan) {
    return ruleBlockers(evaluateRules(normalizeRules(s.settings.rules), { plan, ctx: rulesCtx(plan.id), equity: s.settings.paper_equity + unrealized(), price: getPrices()[plan.asset], zoneEntry: s.settings.risk.zone_entry }));
  }

  function run(action) {
    const plan = s.plans.find((p) => p.id === action.planId);
    if (!plan) return null;
    const before = Number(plan.realized_pnl) || 0;
    const px = getPrices()[plan.asset];
    const res = applyAction(plan, action, px, s.settings.risk, iso());
    const next = { ...res.plan, pending_update: null };
    upsert(next);
    for (const e of res.events) event(e.kind, e.message, plan.id);
    s.settings.paper_equity = round2(s.settings.paper_equity + ((Number(res.plan.realized_pnl) || 0) - before));
    return afterChange(plan, next);
  }

  function samplePost() {
    const px = getPrices();
    const P = (a) => px[a] || SEEDP[a];
    const open = s.plans.filter((p) => ['open', 'placed', 'pending_approval'].includes(p.status) && p.author && p.author.startsWith('demo_'));
    const steps = [
      () => { const a = 'BTC'; const p = P(a); return { author: 'demo_alpha', text: `Long $${a} ${fmt(a, p * 0.9985)} - ${fmt(a, p * 1.0005)}\nSL ${fmt(a, p * 0.988)}\nTP1 ${fmt(a, p * 1.012)} / TP2 ${fmt(a, p * 1.024)}\n5x` }; },
      () => ({ author: 'demo_beta', text: '$BTC funding is getting frothy again. Careful chasing longs up here.' }),
      () => { const a = 'ETH'; const p = P(a); return { author: 'demo_beta', text: `Shorting ${a} ${fmt(a, p * 1.001)}-${fmt(a, p * 1.004)}, stop ${fmt(a, p * 1.016)}, targets ${fmt(a, p * 0.985)} / ${fmt(a, p * 0.97)}` }; },
      () => (open.some((p) => p.asset === 'BTC' && p.status === 'open') ? { author: 'demo_alpha', text: 'Move SL to entry on the $BTC long, risk off.' } : { author: 'demo_alpha', text: 'GM. Patience today, levels marked.' }),
      () => { const a = 'SOL'; const p = P(a); return { author: 'demo_alpha', text: `$SOL long ${fmt(a, p * 0.985)}-${fmt(a, p * 0.99)} limit, sl ${fmt(a, p * 0.972)}, tp ${fmt(a, p * 1.02)} ${fmt(a, p * 1.04)}` }; },
      () => (open.some((p) => p.asset === 'SOL') ? { author: 'demo_alpha', text: 'Cancel that SOL order, structure changed.' } : { author: 'demo_alpha', text: 'Watching SOL here.' }),
      () => (open.some((p) => p.status === 'open') ? { author: 'demo_alpha', text: 'Taking 50% off here, good move.' } : { author: 'demo_beta', text: 'Quiet market, sitting on hands.' }),
      () => { const a = 'XRP'; const p = P(a); return { author: 'demo_beta', text: `XRP short ${fmt(a, p * 1.002)} | SL ${fmt(a, p * 1.02)} | TP ${fmt(a, p * 0.975)}` }; },
    ];
    const f = steps[script % steps.length];
    script += 1;
    return f();
  }

  function ingest(post) {
    const t = { id: `${post.simulated ? 'sim-' : ''}${Date.now()}`, author: post.author, text: post.text, created_at: iso(), url: '#', in_reply_to_id: null };
    const px = getPrices();
    const ctx = { author: t.author, prices: px, assets: s.settings.risk.allowed_assets, openPlans: s.plans.filter((p) => ACTIVE_STATUSES.includes(p.status) && p.author === t.author).map((p) => ({ id: p.id, symbol: p.asset, side: p.side, entry_low: p.entry_low, entry_high: p.entry_high, stop_loss: p.stop_loss, take_profits: p.take_profits, status: p.status, tweet_id: p.tweet_id, author: p.author, created_at: p.created_at })) };
    const analysis = analyzeTweet(t.text, ctx);
    const raw = onTweet({ tweet: { tweet_id: t.id, author: t.author }, analysis, settings: s.settings, plans: s.plans, price: px[analysis.symbol], equity: s.settings.paper_equity + unrealized(), dailyPnl: 0, now: iso() });
    const result = applyRulesToDecision(raw, { rules: s.settings.rules, ctx: rulesCtx(), equity: s.settings.paper_equity + unrealized(), price: px[analysis.symbol], zoneEntry: s.settings.risk.zone_entry });
    s.tweets.unshift({ id: uuid(), tweet_id: t.id, author: t.author, text: t.text, url: null, tweet_at: t.created_at, analysis, decision: result.decision, plan_id: result.plan ? result.plan.id : null, created_at: iso() });
    s.tweets = s.tweets.slice(0, 80);
    event('tweet', `@${t.author}: ${t.text.split('\n')[0]}`, result.plan && result.plan.id);
    if (result.plan && ['plan_created', 'pending_approval', 'blocked'].includes(result.decision)) upsert(result.plan);
    if (result.decision === 'update_pending' && result.plan) upsert({ ...result.plan, pending_update: result.pendingUpdate });
    for (const e of result.events) event(e.kind, e.message, result.plan && result.plan.id);
    for (const a of result.actions) run(a);
    toast(`@${t.author} · ${analysis.kind === 'trade_plan' ? analysis.summary : analysis.kind === 'update' ? `update: ${analysis.update && analysis.update.action}` : 'commentary'}`, { icon: 'bolt' });
  }

  function step() {
    const px = getPrices();
    if (!Object.keys(px).length) return;
    for (const p of s.plans.filter((q) => q.mode === 'paper' && (q.status === 'placed' || q.status === 'open'))) {
      const cur = px[p.asset];
      if (!cur) continue;
      const prev = lastPx[p.asset] || cur;
      const before = Number(p.realized_pnl) || 0;
      const r = paperStep(p, { high: Math.max(prev, cur), low: Math.min(prev, cur), close: cur }, s.settings.risk, iso());
      if (r.plan !== p) {
        upsert(r.plan);
        for (const e of r.events) { event(e.kind, e.message, p.id); toast(e.message, { tone: /stop/i.test(e.message) ? 'warn' : 'good' }); }
        s.settings.paper_equity = round2(s.settings.paper_equity + ((Number(r.plan.realized_pnl) || 0) - before));
        afterChange(p, r.plan);
      } else if (hedgeNeedsClose(p)) settleHedge(p, 'expired');
    }
    lastPx = { ...px };
    for (const p of s.plans.filter((q) => q.status === 'pending_approval')) {
      if ((Date.now() - Date.parse(p.created_at)) / 60000 > s.settings.risk.entry_timeout_min) upsert({ ...p, status: 'expired', closed_at: iso(), close_reason: 'approval_timeout' });
    }
    quant.step();
    // The first sample post waits a moment for the strategies, so both get to show what they do.
    if (s.settings.bot_enabled && Date.now() >= nextTweetAt && (quant.ready() || Date.now() - startedAt > 12000)) {
      ingest(samplePost());
      nextTweetAt = Date.now() + (script <= 3 ? 9000 : 38000 + Math.random() * 22000);
    }
    push();
  }

  async function command(type, p = {}) {
    const px = getPrices();
    const equity = s.settings.paper_equity + unrealized();
    switch (type) {
      case 'place_order': {
        const analysis = { kind: 'trade_plan', symbol: p.asset, side: p.side, entry: p.entry_type === 'market' ? { type: 'market' } : { type: p.entry_type || 'limit', low: Number(p.entry_low), high: Number(p.entry_high || p.entry_low) }, stopLoss: p.stop_loss ? Number(p.stop_loss) : null, takeProfits: (p.take_profits || []).map(Number).filter(Boolean), leverage: Number(p.leverage) || null, confidence: 1, summary: 'Manual order' };
        const st = p.risk_pct ? { ...s.settings, risk: { ...s.settings.risk, risk_pct: Number(p.risk_pct) } } : s.settings;
        const { plan, sizing } = buildPlan(analysis, { settings: st, price: px[p.asset], equity, source: 'manual', now: iso() });
        const check = checkPlan(plan, { settings: s.settings, price: px[p.asset], openPlans: s.plans, equity, sizing });
        if (!check.ok && !p.force) throw new Error(check.blockers.join('; '));
        const broken = ruleIssues(plan);
        if (broken.length && !p.force) throw new Error(broken.join('; '));
        upsert({ ...plan, status: 'approved', notes: check.warnings.join(' · ') || null });
        event('command', `Manual ${plan.side} ${plan.asset}: ${plan.size_contracts} contracts`, plan.id);
        const res = run({ type: 'execute', planId: plan.id });
        push();
        return { planId: plan.id, status: res && res.status };
      }
      case 'approve_plan': {
        const plan = s.plans.find((q) => q.id === p.planId);
        if (!plan || plan.status !== 'pending_approval') throw new Error('This plan is no longer awaiting approval');
        const check = checkPlan(plan, { settings: s.settings, price: px[plan.asset], openPlans: s.plans, equity });
        if (!check.ok && !p.force) throw new Error(check.blockers.join('; '));
        const broken = ruleIssues(plan);
        if (broken.length && !p.force) throw new Error(broken.join('; '));
        upsert({ ...plan, status: 'approved' });
        run({ type: 'execute', planId: plan.id });
        push();
        return { ok: true };
      }
      case 'reject_plan': { const plan = s.plans.find((q) => q.id === p.planId); if (plan) upsert({ ...plan, status: 'rejected', closed_at: iso(), close_reason: 'rejected' }); push(); return { ok: true }; }
      case 'apply_update': { const plan = s.plans.find((q) => q.id === p.planId); if (!plan || !plan.pending_update) throw new Error('No pending update'); run(plan.pending_update); push(); return { ok: true }; }
      case 'dismiss_update': { const plan = s.plans.find((q) => q.id === p.planId); if (plan) upsert({ ...plan, pending_update: null }); push(); return { ok: true }; }
      case 'cancel_plan': run({ type: 'cancel', planId: p.planId, reason: 'manual' }); push(); return { ok: true };
      case 'close_plan': run({ type: 'close', planId: p.planId, percent: Number(p.percent) || 100, reason: 'manual_close' }); push(); return { ok: true };
      case 'move_sl': run({ type: 'move_sl', planId: p.planId, price: Number(p.price) }); push(); return { ok: true };
      case 'set_tps': run({ type: 'set_tps', planId: p.planId, prices: (p.prices || []).map(Number) }); push(); return { ok: true };
      case 'kill_switch':
        if (p.on === false) { s.settings.kill_switch = false; event('risk', 'Kill switch released'); push(); return { ok: true }; }
        s.settings.kill_switch = true;
        for (const q of s.plans.filter((r) => ['pending_approval', 'approved', 'placed', 'open'].includes(r.status))) {
          if (q.status === 'open') run({ type: 'close', planId: q.id, percent: 100, reason: 'kill_switch' });
          else upsert({ ...q, status: 'cancelled', closed_at: iso(), close_reason: 'kill_switch' });
        }
        event('risk', 'KILL SWITCH — all ARTHA demo trades closed or cancelled');
        push();
        return { ok: true, unresolved: [] };
      case 'next_post': nextTweetAt = 0; return { ok: true };
      case 'simulate_post': {
        const author = String(p.author || 'demo_alpha').replace(/^@/, '');
        ingest({ author, text: String(p.text || ''), simulated: true });
        push();
        const t = s.tweets[0];
        return { decision: t && t.decision, planId: t && t.plan_id };
      }
      case 'analyze_text': {
        const a = analyzeTweet(String(p.text || ''), { author: p.author || null, prices: px, assets: s.settings.risk.allowed_assets, openPlans: [] });
        return { analysis: a, confluence: null };
      }
      case 'reset_paper':
        s.plans = s.plans.filter((q) => q.mode !== 'paper' || ['closed'].includes(q.status));
        s.settings.paper_equity = s.settings.paper_start_equity = Number(p.equity) || 10000;
        s.plans = [];
        event('info', `Paper account reset to $${s.settings.paper_equity}`);
        push();
        return { ok: true };
      case 'hedge_quote': {
        const plan = s.plans.find((q) => q.id === p.planId);
        if (!plan) throw new Error('Plan not found');
        const res = planHedge(plan, chainOf(plan.asset), { hedgeSettings: s.settings.hedge, equity: s.settings.paper_equity, force: true });
        if (res.skip) throw new Error(res.skip);
        return { suggestion: res.suggestion };
      }
      case 'add_hedge': {
        const plan = s.plans.find((q) => q.id === p.planId);
        if (!plan || plan.status !== 'open') throw new Error('Hedges can only be added to open positions');
        if (plan.hedge && plan.hedge.status === 'open') throw new Error('This position is already hedged');
        const next = attachHedge(plan, true);
        push();
        return { hedge: next.hedge };
      }
      case 'close_hedge': {
        const plan = s.plans.find((q) => q.id === p.planId);
        if (!plan || !plan.hedge || plan.hedge.status !== 'open') throw new Error('No open hedge on this plan');
        const next = settleHedge(plan, 'manual');
        push();
        return { hedge: next.hedge };
      }
      case 'quant_research':
      case 'quant_close':
      case 'quant_resume': return quant.command(type);
      case 'test_connections': return { market: Object.keys(px).length ? 'ok' : 'offline', delta: 'demo', x: 'demo', llm: 'demo', telegram: 'demo' };
      case 'reload_settings': return { ok: true };
      default: throw new Error(`Unknown command ${type}`);
    }
  }

  return {
    snapshot: () => ({ settings: { ...s.settings }, plans: [...s.plans], tweets: [...s.tweets], events: [...s.events], equity: equityCurve(), wstate: wstate(), quant: quant.snapshot() }),
    start() {
      if (timer) return;
      timer = setInterval(() => { try { step(); } catch (e) { console.error(e); } }, 1500);
      refreshChains();
      setInterval(refreshChains, 60000);
      setInterval(persist, 10000);
    },
    saveSettings(patch) {
      Object.assign(s.settings, patch);
      s.settings.risk = mergeRisk(s.settings.risk);
      push();
      persist();
    },
    command,
    describe: describeAction,
    triggerPost() { nextTweetAt = 0; },
    ingest: (post) => { ingest(post); push(); },
    chainOf,
  };
}
