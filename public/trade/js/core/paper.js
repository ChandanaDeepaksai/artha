// Paper broker: realistic simulation of entries, partial take-profits, stops and fees
// using price bars (high/low catch wicks between checks). Pure.
import { MARKETS } from './markets.js';
import { mergeRisk, entryRef } from './risk.js';

const dir = (side) => (side === 'long' ? 1 : -1);
const r2 = (n) => Math.round(n * 100) / 100;

function cvOf(plan) {
  const m = MARKETS[plan.asset];
  return m ? m.contractValue : 1;
}

export function unrealizedPnl(plan, price) {
  if (plan.status !== 'open' || !(plan.entry_fill > 0) || !(price > 0)) return 0;
  return (price - plan.entry_fill) * dir(plan.side) * (Number(plan.remaining) || 0) * cvOf(plan);
}

function fill(plan, price, risk, now, kind) {
  const slip = (risk.slippage_bps / 10000) * price * (kind === 'market' ? 1 : 0);
  const px = price + slip * dir(plan.side);
  const qty = plan.size_contracts * cvOf(plan);
  const fee = qty * px * (kind === 'market' ? risk.taker_fee : risk.maker_fee);
  return {
    ...plan,
    status: 'open',
    entry_fill: px,
    remaining: plan.size_contracts,
    opened_at: now,
    fees: r2((Number(plan.fees) || 0) + fee),
    realized_pnl: r2((Number(plan.realized_pnl) || 0) - fee),
    fills: [...(plan.fills || []), { type: 'entry', price: px, contracts: plan.size_contracts, fee: r2(fee), at: now }],
    updated_at: now,
  };
}

/** Place a plan in paper mode. Market entries fill immediately at `price`. */
export function paperExecute(plan, price, riskSettings, now = new Date().toISOString()) {
  const risk = mergeRisk(riskSettings);
  if (!(plan.size_contracts > 0)) return { plan: { ...plan, status: 'error', notes: 'Size is zero' }, events: [{ kind: 'error', message: 'Paper order not placed: size is zero' }] };
  if (plan.entry_type === 'market' || plan.entry_low == null) {
    const p = fill(plan, price, risk, now, 'market');
    return { plan: p, events: [{ kind: 'fill', message: `Paper ${p.side} ${p.asset} filled at ${p.entry_fill.toFixed(4)} (${p.size_contracts} contracts)` }] };
  }
  return { plan: { ...plan, status: 'placed', updated_at: now }, events: [{ kind: 'order', message: `Paper limit order resting for ${plan.side} ${plan.asset} at ${entryRef(plan, price, risk.zone_entry)}` }] };
}

function closePortion(plan, contracts, price, reason, risk, now, kind = 'market') {
  const c = Math.min(Number(plan.remaining) || 0, Math.max(0, Math.round(contracts)));
  if (c <= 0) return { plan, event: null };
  const qty = c * cvOf(plan);
  const fee = qty * price * (kind === 'market' ? risk.taker_fee : risk.maker_fee);
  const pnl = (price - plan.entry_fill) * dir(plan.side) * qty - fee;
  const remaining = (Number(plan.remaining) || 0) - c;
  const next = {
    ...plan,
    remaining,
    fees: r2((Number(plan.fees) || 0) + fee),
    realized_pnl: r2((Number(plan.realized_pnl) || 0) + pnl),
    fills: [...(plan.fills || []), { type: reason, price, contracts: c, pnl: r2(pnl), fee: r2(fee), at: now }],
    updated_at: now,
  };
  if (remaining <= 0) Object.assign(next, { status: 'closed', exit_price: price, closed_at: now, close_reason: reason });
  return { plan: next, event: { kind: 'close', message: `Paper ${reason.replace(/_/g, ' ')}: ${c} ${plan.asset} contracts at ${price} (${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USD)`, data: { pnl: r2(pnl) } } };
}

/** Manual / tweet-driven close of a % of the remaining position. */
export function paperClose(plan, price, percent = 100, reason = 'manual_close', riskSettings, now = new Date().toISOString()) {
  const risk = mergeRisk(riskSettings);
  if (plan.status !== 'open') return { plan, events: [] };
  const contracts = percent >= 100 ? plan.remaining : Math.max(1, Math.floor((plan.remaining * percent) / 100));
  const { plan: p, event } = closePortion(plan, contracts, price, reason, risk, now);
  return { plan: p, events: event ? [event] : [] };
}

/**
 * Advance a paper plan through a price bar { high, low, close, time }.
 * Order of checks is conservative: if a bar touches both the stop and a target, the stop wins.
 */
export function paperStep(plan, bar, riskSettings, now = new Date().toISOString()) {
  const risk = mergeRisk(riskSettings);
  const events = [];
  let p = plan;
  if (!bar || !(bar.high > 0)) return { plan: p, events };
  if (p.status === 'placed') {
    const lvl = entryRef(p, bar.close, risk.zone_entry);
    const ageMin = (Date.parse(now) - Date.parse(p.created_at)) / 60000;
    if (p.side === 'long' ? bar.low <= lvl : bar.high >= lvl) {
      p = fill(p, lvl, risk, now, 'limit');
      events.push({ kind: 'fill', message: `Paper ${p.side} ${p.asset} limit filled at ${lvl}` });
    } else if (risk.entry_timeout_min > 0 && ageMin > risk.entry_timeout_min) {
      return { plan: { ...p, status: 'expired', closed_at: now, close_reason: 'entry_timeout', updated_at: now }, events: [{ kind: 'cancel', message: `Paper ${p.side} ${p.asset} entry expired after ${risk.entry_timeout_min} min` }] };
    } else return { plan: p, events };
  }
  if (p.status !== 'open') return { plan: p, events };
  const sl = Number(p.stop_loss) || 0;
  if (sl > 0 && (p.side === 'long' ? bar.low <= sl : bar.high >= sl)) {
    const reason = p.fills.some((f) => f.type === 'take_profit') && Math.abs(sl - p.entry_fill) / p.entry_fill < 0.0005 ? 'breakeven_stop' : 'stop_loss';
    const r = closePortion(p, p.remaining, sl, reason, risk, now);
    return { plan: r.plan, events: [...events, r.event] };
  }
  const tps = p.take_profits || [];
  let idx = Number(p.tp_index) || 0;
  while (idx < tps.length && p.status === 'open') {
    const tp = Number(tps[idx]);
    const hit = p.side === 'long' ? bar.high >= tp : bar.low <= tp;
    if (!hit) break;
    const isLast = idx === tps.length - 1;
    const split = risk.tp_split[idx] != null ? risk.tp_split[idx] : 100;
    const contracts = isLast ? p.remaining : Math.max(1, Math.floor((p.size_contracts * split) / 100));
    const r = closePortion(p, contracts, tp, 'take_profit', risk, now, 'limit');
    p = { ...r.plan, tp_index: idx + 1 };
    if (r.event) events.push({ ...r.event, message: r.event.message.replace('take profit', `TP${idx + 1}`) });
    if (idx === 0 && risk.breakeven_after_tp1 && p.status === 'open') {
      p = { ...p, stop_loss: p.entry_fill };
      events.push({ kind: 'modify', message: `Paper stop moved to breakeven (${p.entry_fill.toFixed(4)}) after TP1` });
    }
    idx += 1;
  }
  return { plan: p, events };
}

export function applyAction(plan, action, price, riskSettings, now = new Date().toISOString()) {
  switch (action.type) {
    case 'execute': return paperExecute(plan, price, riskSettings, now);
    case 'cancel':
      if (plan.status === 'open') return paperClose(plan, price, 100, 'cancelled_by_author', riskSettings, now);
      return { plan: { ...plan, status: 'cancelled', closed_at: now, close_reason: action.reason || 'cancelled', updated_at: now }, events: [{ kind: 'cancel', message: `Cancelled ${plan.side} ${plan.asset} (${action.reason || 'manual'})` }] };
    case 'close': return paperClose(plan, price, action.percent || 100, action.reason ? action.reason.toLowerCase().replace(/[^a-z]+/g, '_') : 'manual_close', riskSettings, now);
    case 'move_sl': return { plan: { ...plan, stop_loss: action.price, updated_at: now }, events: [{ kind: 'modify', message: `Stop for ${plan.side} ${plan.asset} moved to ${action.price}` }] };
    case 'set_tps': return { plan: { ...plan, take_profits: action.prices, tp_index: 0, updated_at: now }, events: [{ kind: 'modify', message: `Targets for ${plan.side} ${plan.asset} set to ${action.prices.join(' / ')}` }] };
    default: return { plan, events: [] };
  }
}
