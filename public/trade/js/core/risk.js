// Position sizing and risk checks. Every order — manual or automated — passes through here.
import { MARKETS } from './markets.js';

export const DEFAULT_RISK = {
  risk_pct: 1,                 // % of equity lost if the stop is hit
  max_leverage: 10,
  default_leverage: 5,
  max_positions: 3,
  max_daily_loss_pct: 3,       // trips the kill switch
  max_notional_usd: 5000,
  require_sl: true,
  max_chase_pct: 0.6,          // don't enter if price already ran this % beyond the planned entry
  min_confidence: 0.7,         // analyzer confidence needed for auto-execution
  min_confluence: 0,           // technical checks that must agree (0 = off)
  allowed_assets: ['BTC', 'ETH', 'XRP', 'SOL'],
  tp_split: [50, 30, 20],      // % of the position closed at TP1, TP2, TP3…
  breakeven_after_tp1: true,
  entry_timeout_min: 240,      // cancel unfilled entries after this many minutes
  zone_entry: 'mid',           // 'mid' | 'edge' (edge = better price side of the zone)
  slippage_bps: 5,
  taker_fee: 0.0005,
  maker_fee: 0.0002,
  cancel_closes_open: true,    // a "cancel/stop" tweet closes a position that already filled
  follow_updates: true,        // apply SL moves / closes from the same author automatically
  max_tweet_age_min: 10,       // older tweets (e.g. after downtime) are analysed but never traded
};

export const mergeRisk = (r) => ({ ...DEFAULT_RISK, ...(r || {}) });

/** GST charged on Delta Exchange India trading fees. */
export const FEE_GST = 0.18;
/** Cost of one taker fill per unit of notional, GST included (market entries and stop exits are taker fills). */
export const takerCostRate = (risk) => Math.max(0, Number(risk && risk.taker_fee) || 0) * (1 + FEE_GST);

const ACTIVE = new Set(['approved', 'placed', 'open']);

/** Price we expect to enter at (for sizing and checks). */
export function entryRef(plan, price, zoneEntry = 'mid') {
  const lo = plan.entry_low != null ? Number(plan.entry_low) : null;
  const hi = plan.entry_high != null ? Number(plan.entry_high) : null;
  if (plan.entry_type === 'market' || (lo == null && hi == null)) return Number(price) || null;
  if (plan.entry_type === 'zone' && lo != null && hi != null) {
    if (zoneEntry === 'edge') return plan.side === 'long' ? Math.min(lo, hi) : Math.max(lo, hi);
    return (lo + hi) / 2;
  }
  return lo != null ? lo : hi;
}

export function sizePosition({ equity, riskPct, entry, stop, contractValue, leverage, maxLeverage, maxNotional, feeRate = 0, slippageBps = 0 }) {
  const issues = [];
  const eq = Number(equity) || 0;
  const px = Number(entry) || 0;
  const cv = Number(contractValue) || 1;
  if (eq <= 0) return { contracts: 0, qty: 0, notional: 0, margin: 0, leverage: 0, riskUsd: 0, riskBudget: 0, capped: null, issues: ['No equity available'] };
  if (px <= 0) return { contracts: 0, qty: 0, notional: 0, margin: 0, leverage: 0, riskUsd: 0, riskBudget: 0, capped: null, issues: ['No entry price'] };
  const lev = Math.max(1, Math.min(Number(leverage) || 1, Number(maxLeverage) || Number(leverage) || 1));
  const budget = eq * ((Number(riskPct) || 0) / 100);
  let contracts;
  let capped = null;
  const sl = Number(stop) || 0;
  // Loss per contract if the stop is hit: the price distance plus taker fees on the entry and on the stop's
  // exit, plus slippage on that market exit — so "1% risk" means at most 1% lost with costs included.
  const fee = Math.max(0, Number(feeRate) || 0);
  const slip = Math.max(0, Number(slippageBps) || 0) / 10000;
  const lossPer = sl > 0 && sl !== px ? (Math.abs(px - sl) + (px + sl) * fee + sl * slip) * cv : 0;
  if (sl > 0 && sl !== px) {
    contracts = Math.floor(budget / lossPer);
  } else {
    contracts = Math.floor((budget * lev) / (px * cv));
    issues.push('No stop loss — sized by margin instead of risk');
  }
  const maxByMargin = Math.floor((eq * lev) / (px * cv));
  if (contracts > maxByMargin) { contracts = maxByMargin; capped = 'margin'; }
  if (Number(maxNotional) > 0) {
    const maxByNotional = Math.floor(Number(maxNotional) / (px * cv));
    if (contracts > maxByNotional) { contracts = maxByNotional; capped = 'notional'; }
  }
  if (contracts < 1) { contracts = 0; issues.push('Position size rounds to zero for this risk'); }
  const qty = contracts * cv;
  const notional = qty * px;
  return {
    contracts, qty, notional, margin: notional / lev, leverage: lev,
    riskUsd: sl > 0 ? lossPer * contracts : null, riskBudget: budget, capped, issues,
  };
}

export function liquidationPrice(side, entry, leverage, mmr = 0.005) {
  const e = Number(entry);
  const lev = Math.max(1, Number(leverage) || 1);
  if (!(e > 0)) return null;
  return side === 'long' ? e * (1 - 1 / lev + mmr) : e * (1 + 1 / lev - mmr);
}

export function rewardRisk(plan, entry) {
  const sl = Number(plan.stop_loss);
  const e = Number(entry);
  if (!(sl > 0) || !(e > 0) || sl === e) return [];
  const r = Math.abs(e - sl);
  return (plan.take_profits || []).map((tp) => Math.abs(Number(tp) - e) / r);
}

/**
 * Decide whether a plan may be executed.
 * ctx: { settings, price, openPlans, dailyPnl, equity, confluence, analysis, sizing, auto }
 */
export function checkPlan(plan, ctx = {}) {
  const settings = ctx.settings || {};
  const r = mergeRisk(settings.risk);
  const price = Number(ctx.price) || 0;
  const blockers = [];
  const warnings = [];
  if (settings.kill_switch) blockers.push('Kill switch is on');
  if (!MARKETS[plan.asset]) blockers.push(`${plan.asset || 'This asset'} is not tradable here`);
  else if (!r.allowed_assets.includes(plan.asset)) blockers.push(`${plan.asset} is not in your allowed assets`);
  if (plan.side !== 'long' && plan.side !== 'short') blockers.push('Direction is unclear');
  const ref = entryRef(plan, price, r.zone_entry);
  const sl = Number(plan.stop_loss) || 0;
  if (r.require_sl && !(sl > 0)) blockers.push('No stop loss in the plan');
  if (sl > 0 && ref > 0) {
    if (plan.side === 'long' && sl >= ref) blockers.push('Stop loss is not below the entry (long)');
    if (plan.side === 'short' && sl <= ref) blockers.push('Stop loss is not above the entry (short)');
  }
  if (sl > 0 && price > 0) {
    if (plan.side === 'long' && price <= sl) blockers.push('Price is already through the stop loss');
    if (plan.side === 'short' && price >= sl) blockers.push('Price is already through the stop loss');
  }
  if (price > 0 && ref > 0 && plan.entry_type !== 'market' && Math.abs(ref - price) / price > 0.15) blockers.push('Entry is more than 15% away from the market');
  if (price > 0 && plan.entry_low != null && plan.entry_high != null) {
    const lo = Math.min(plan.entry_low, plan.entry_high);
    const hi = Math.max(plan.entry_low, plan.entry_high);
    const chase = r.max_chase_pct / 100;
    if (plan.side === 'long' && price > hi * (1 + chase)) blockers.push(`Price already ran ${(((price / hi) - 1) * 100).toFixed(2)}% above the entry zone — not chasing`);
    if (plan.side === 'short' && price < lo * (1 - chase)) blockers.push(`Price already fell ${((1 - price / lo) * 100).toFixed(2)}% below the entry zone — not chasing`);
  }
  for (const tp of plan.take_profits || []) {
    if (ref > 0 && ((plan.side === 'long' && tp <= ref) || (plan.side === 'short' && tp >= ref))) { warnings.push(`Target ${tp} is on the wrong side of the entry — ignored`); }
  }
  const open = (ctx.openPlans || []).filter((p) => ACTIVE.has(p.status) && p.id !== plan.id);
  if (open.length >= r.max_positions) blockers.push(`Already ${open.length} open trades (max ${r.max_positions})`);
  if (settings.mode === 'live' && open.some((p) => p.asset === plan.asset && p.mode === 'live')) blockers.push(`${plan.asset} already has a live trade — Delta nets positions per market, so one live plan per asset`);
  if (open.some((p) => p.asset === plan.asset && p.side !== plan.side)) warnings.push(`An opposite ${plan.asset} position is open`);
  if (open.some((p) => p.asset === plan.asset && p.side === plan.side)) warnings.push(`Adds to an existing ${plan.asset} ${plan.side}`);
  const equity = Number(ctx.equity) || 0;
  if (equity > 0 && Number(ctx.dailyPnl) <= -(equity * r.max_daily_loss_pct) / 100) blockers.push(`Daily loss limit (${r.max_daily_loss_pct}%) reached`);
  if (ctx.analysis) {
    const c = Number(ctx.analysis.confidence) || 0;
    if (ctx.auto && c < r.min_confidence) blockers.push(`Analyzer confidence ${Math.round(c * 100)}% is below your ${Math.round(r.min_confidence * 100)}% minimum`);
    for (const i of ctx.analysis.issues || []) if (!/stop loss/i.test(i) || !r.require_sl) warnings.push(i);
  }
  if (r.min_confluence > 0 && ctx.confluence && Number(ctx.confluence.score) < r.min_confluence) {
    blockers.push(`Only ${ctx.confluence.score}/${ctx.confluence.max} technical checks agree (min ${r.min_confluence})`);
  }
  if (Number(plan.leverage) > r.max_leverage) warnings.push(`Leverage capped at ${r.max_leverage}x`);
  if (ctx.sizing) {
    if (ctx.sizing.contracts < 1) blockers.push('Position size rounds to zero — raise risk % or equity');
    if (ctx.sizing.capped === 'notional') warnings.push(`Size capped by max notional ($${r.max_notional_usd})`);
    if (ctx.sizing.capped === 'margin') warnings.push('Size capped by available margin');
  }
  return { ok: blockers.length === 0, blockers: [...new Set(blockers)], warnings: [...new Set(warnings)] };
}
