// Decision engine: turns an analysed tweet into a plan or an update action.
// Pure — the worker (live/paper) and the browser demo both use it.
import { MARKETS, roundToTick } from './markets.js';
import { DEFAULT_RISK, mergeRisk, entryRef, sizePosition, checkPlan, takerCostRate } from './risk.js';
import { uuid } from '../../../js/lib/util.js';

export const ACTIVE_STATUSES = ['pending_approval', 'approved', 'placed', 'open'];
export const LIVE_STATUSES = ['approved', 'placed', 'open'];

const norm = (h) => String(h || '').replace(/^@/, '').toLowerCase();

export function findSource(settings, author) {
  return (settings.sources || []).find((s) => norm(s.handle) === norm(author)) || null;
}

/** Automatic execution requires the user's global opt-in and an enabled source-level opt-in. */
export function isAutoTradingEnabled(settings = {}, source = null) {
  return !!(settings.bot_enabled === true && settings.auto_execute === true && !settings.kill_switch && source && source.enabled !== false && source.auto === true);
}

/** Signal-driven changes to existing orders need the same opt-in plus follow-up permission. */
export function isAutoUpdateEnabled(settings = {}, source = null) {
  return isAutoTradingEnabled(settings, source) && mergeRisk(settings.risk).follow_updates;
}

/** Build a sized plan from an analysis (does not decide approval). */
export function buildPlan(analysis, { tweet = null, settings = {}, price, equity, now = new Date().toISOString(), source = 'tweet' } = {}) {
  const r = mergeRisk(settings.risk);
  const m = MARKETS[analysis.symbol];
  const tick = m ? m.tick : 0.01;
  const lo = analysis.entry && analysis.entry.low != null ? roundToTick(Number(analysis.entry.low), tick) : null;
  const hi = analysis.entry && analysis.entry.high != null ? roundToTick(Number(analysis.entry.high), tick) : lo;
  const entryType = analysis.entry ? analysis.entry.type || (lo != null && hi != null && lo !== hi ? 'zone' : lo != null ? 'limit' : 'market') : 'market';
  const side = analysis.side;
  const tps = (analysis.takeProfits || []).map((t) => roundToTick(Number(t), tick)).filter((t) => t > 0);
  const plan = {
    id: uuid(),
    source,
    author: tweet ? tweet.author : analysis.author || null,
    tweet_id: tweet ? tweet.tweet_id : null,
    asset: analysis.symbol,
    product_symbol: m ? m.symbol : `${analysis.symbol}USD`,
    side,
    entry_type: entryType,
    entry_low: lo != null && hi != null ? Math.min(lo, hi) : lo,
    entry_high: lo != null && hi != null ? Math.max(lo, hi) : hi,
    stop_loss: analysis.stopLoss != null ? roundToTick(Number(analysis.stopLoss), tick) : null,
    take_profits: side === 'short' ? tps.sort((a, b) => b - a) : tps.sort((a, b) => a - b),
    leverage: Math.min(Number(analysis.leverage) || r.default_leverage, r.max_leverage),
    confidence: Number(analysis.confidence) || 0,
    status: 'pending_approval',
    mode: settings.mode || 'paper',
    blockers: [],
    orders: {},
    fills: [],
    tp_index: 0,
    realized_pnl: 0,
    fees: 0,
    created_at: now,
    updated_at: now,
  };
  const ref = entryRef(plan, price, r.zone_entry);
  const sizing = sizePosition({
    equity, riskPct: r.risk_pct, entry: ref, stop: plan.stop_loss, contractValue: m ? m.contractValue : 1,
    leverage: plan.leverage, maxLeverage: Math.min(r.max_leverage, m ? m.maxLeverage : r.max_leverage), maxNotional: r.max_notional_usd,
    feeRate: takerCostRate(r), slippageBps: r.slippage_bps,
  });
  plan.size_contracts = sizing.contracts;
  plan.remaining = sizing.contracts;
  plan.risk_usd = sizing.riskUsd != null ? Math.round(sizing.riskUsd * 100) / 100 : null;
  return { plan, sizing };
}

/**
 * React to a newly analysed tweet.
 * input: { tweet, analysis, settings, plans, price, equity, dailyPnl, confluence, now }
 * returns { decision, plan?, actions: [...], events: [{kind, message, data}] }
 */
export function onTweet(input) {
  const { tweet, analysis, settings = {}, plans = [], price, equity, dailyPnl = 0, confluence = null, now = new Date().toISOString() } = input;
  const events = [];
  const actions = [];
  const src = findSource(settings, tweet && tweet.author);
  if (tweet && !src) return { decision: 'ignored', actions, events: [{ kind: 'info', message: `@${tweet.author} is not a followed source` }] };
  if (src && src.enabled === false) return { decision: 'ignored', actions, events: [{ kind: 'info', message: `@${src.handle} is paused` }] };

  if (!analysis || analysis.kind === 'irrelevant') return { decision: 'ignored', actions, events };
  if (analysis.kind === 'commentary') {
    return { decision: 'commentary', actions, events: [{ kind: 'analysis', message: analysis.summary || 'Commentary', data: { sentiment: analysis.sentiment } }] };
  }

  if (analysis.kind === 'trade_plan') {
    if (!analysis.symbol || !MARKETS[analysis.symbol]) {
      return { decision: 'ignored', actions, events: [{ kind: 'info', message: `Plan for ${analysis.symbol || 'an unknown asset'} — not tradable on your setup` }] };
    }
    const { plan, sizing } = buildPlan(analysis, { tweet, settings, price, equity, now });
    const auto = isAutoTradingEnabled(settings, src);
    const check = checkPlan(plan, { settings, price, openPlans: plans, dailyPnl, equity, confluence, analysis, sizing, auto });
    plan.blockers = check.blockers;
    plan.confluence = confluence;
    plan.notes = check.warnings.join(' · ') || null;
    if (!check.ok) {
      plan.status = 'blocked';
      events.push({ kind: 'risk', message: `Blocked ${plan.side} ${plan.asset}: ${check.blockers.join('; ')}`, data: { blockers: check.blockers } });
      return { decision: 'blocked', plan, actions, events };
    }
    if (auto) {
      plan.status = 'approved';
      actions.push({ type: 'execute', planId: plan.id });
      events.push({ kind: 'analysis', message: `Auto-executing ${analysis.summary}`, data: { warnings: check.warnings } });
      return { decision: 'plan_created', plan, actions, events };
    }
    plan.status = 'pending_approval';
    events.push({ kind: 'analysis', message: `Awaiting your approval: ${analysis.summary}`, data: { warnings: check.warnings } });
    return { decision: 'pending_approval', plan, actions, events };
  }

  if (analysis.kind === 'update' && analysis.update) {
    const target = resolveTarget(analysis, plans, tweet);
    if (!target) return { decision: 'ignored', actions, events: [{ kind: 'info', message: `Update "${analysis.update.action}" has no matching open plan` }] };
    const action = updateToAction(analysis.update, target, settings, price);
    if (!action) return { decision: 'ignored', actions, events: [{ kind: 'info', message: `Noted "${analysis.update.action}" for ${target.asset} — nothing to change` }], plan: target };
    const autoUpdates = isAutoUpdateEnabled(settings, src);
    if (action.type === 'invalid') {
      return { decision: 'ignored', plan: target, actions, events: [{ kind: 'risk', message: action.reason }] };
    }
    if (autoUpdates) {
      actions.push(action);
      events.push({ kind: 'modify', message: `${describeAction(action, target)} (from @${tweet ? tweet.author : '?'})`, data: action });
      return { decision: 'update_applied', plan: target, actions, events };
    }
    events.push({ kind: 'modify', message: `Suggested: ${describeAction(action, target)} — approve in Signals`, data: action });
    return { decision: 'update_pending', plan: target, pendingUpdate: action, actions, events };
  }
  return { decision: 'ignored', actions, events };
}

export function resolveTarget(analysis, plans, tweet) {
  const u = analysis.update || {};
  const pool = plans.filter((p) => ACTIVE_STATUSES.includes(p.status));
  if (u.targetPlanId) {
    const p = pool.find((x) => x.id === u.targetPlanId);
    if (p) return p;
  }
  if (tweet && tweet.in_reply_to_id) {
    const p = pool.find((x) => x.tweet_id === tweet.in_reply_to_id);
    if (p) return p;
  }
  const mine = pool.filter((p) => !tweet || norm(p.author) === norm(tweet.author));
  const bySym = analysis.symbol ? mine.filter((p) => p.asset === analysis.symbol) : mine;
  const list = (bySym.length ? bySym : analysis.symbol ? [] : mine).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  if (!list.length) return null;
  if (!analysis.symbol && list.length > 1 && new Set(list.map((p) => p.asset)).size > 1) return null; // ambiguous
  return list[0];
}

function updateToAction(update, plan, settings, price) {
  const r = mergeRisk(settings.risk);
  const filled = plan.status === 'open';
  const p = Number(price) || null;
  switch (update.action) {
    case 'cancel':
      if (filled) return r.cancel_closes_open ? { type: 'close', planId: plan.id, percent: 100, reason: 'Author cancelled' } : null;
      return { type: 'cancel', planId: plan.id, reason: 'Author cancelled' };
    case 'close':
    case 'sl_hit':
      return filled ? { type: 'close', planId: plan.id, percent: 100, reason: update.action === 'sl_hit' ? 'Author stopped out' : 'Author closed' } : { type: 'cancel', planId: plan.id, reason: 'Author closed before fill' };
    case 'partial_close': {
      const pct = Math.min(100, Math.max(1, Number(update.percent) || 50));
      return filled ? { type: 'close', planId: plan.id, percent: pct, reason: `Author took ${pct}% off` } : null;
    }
    case 'breakeven': {
      const be = Number(plan.entry_fill) || entryRef(plan, p);
      return be ? guardSl({ type: 'move_sl', planId: plan.id, price: be, reason: 'Stop to breakeven' }, plan, p) : null;
    }
    case 'move_sl':
      return update.value ? guardSl({ type: 'move_sl', planId: plan.id, price: Number(update.value), reason: 'Author moved stop' }, plan, p) : null;
    case 'move_tp':
      return update.value ? { type: 'set_tps', planId: plan.id, prices: [Number(update.value)], reason: 'Author changed target' } : null;
    case 'tp_hit':
      return null; // targets are handled by our own TP orders
    default:
      return null;
  }
}

function guardSl(action, plan, price) {
  if (!price) return action;
  if (plan.side === 'long' && action.price >= price) return { type: 'invalid', reason: `New stop ${action.price} is above the current price ${price} — not applied` };
  if (plan.side === 'short' && action.price <= price) return { type: 'invalid', reason: `New stop ${action.price} is below the current price ${price} — not applied` };
  return action;
}

export function describeAction(a, plan) {
  const label = `${plan.side} ${plan.asset}`;
  switch (a.type) {
    case 'execute': return `Execute ${label}`;
    case 'cancel': return `Cancel ${label} (${a.reason})`;
    case 'close': return `${a.percent >= 100 ? 'Close' : `Close ${a.percent}% of`} ${label} (${a.reason})`;
    case 'move_sl': return `Move ${label} stop to ${a.price}`;
    case 'set_tps': return `Set ${label} targets to ${a.prices.join(' / ')}`;
    default: return a.type;
  }
}

export function planSummary(plan) {
  const entry = plan.entry_type === 'market' ? 'market' : plan.entry_low === plan.entry_high || plan.entry_high == null ? `${plan.entry_low}` : `${plan.entry_low}–${plan.entry_high}`;
  return `${plan.side.toUpperCase()} ${plan.asset} @ ${entry} · SL ${plan.stop_loss ?? '—'} · TP ${(plan.take_profits || []).join(' / ') || '—'} · ${plan.leverage}x`;
}

export { DEFAULT_RISK };
