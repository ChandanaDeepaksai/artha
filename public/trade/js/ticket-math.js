// Order-ticket helpers (pure, unit-tested): what the ticket's risk figure is made of, the caps the worker applies to
// LIVE orders, and what a place_order reply means for the person who pressed Buy / Sell.
import { mergeRisk, DEFAULT_RISK } from './core/risk.js';

/**
 * The ticket's risk split into the price move to the stop and the costs sizing adds on top of it: taker fees (GST
 * included) on the entry and on the stop's exit, plus slippage on that market exit. Same terms as sizePosition, so
 * move + fees + slippage equals sizing.riskUsd. Null without a usable stop or size.
 */
export function riskBreakdown({ entry, stop, contracts, contractValue, feeRate = 0, slippageBps = 0 }) {
  const e = Number(entry) || 0;
  const sl = Number(stop) || 0;
  const n = Number(contracts) || 0;
  const cv = Number(contractValue) || 1;
  if (!(e > 0) || !(sl > 0) || sl === e || !(n >= 1)) return null;
  const fee = Math.max(0, Number(feeRate) || 0);
  const slip = Math.max(0, Number(slippageBps) || 0) / 10000;
  const move = Math.abs(e - sl) * cv * n;
  const fees = (e + sl) * fee * cv * n;
  const slippage = sl * slip * cv * n;
  return { move, fees, slippage, costs: fees + slippage, total: move + fees + slippage };
}

/**
 * Risk settings as the worker applies them to a LIVE order. In live mode the worker clamps the saved settings to its
 * platform caps (the canary's tiny limits, or the operator's hard maxima) whatever the browser stored — the same
 * clamps as enforceHardLimits() in worker/limits.js — so the ticket sizes with them too.
 * Returns { risk, caps, stage, capped }: caps is null outside live mode or before the worker has reported them;
 * capped lists the settings the caps tightened.
 */
export function liveRisk(settings, wstate) {
  const saved = mergeRisk(settings && settings.risk);
  const st = wstate && wstate.statuses;
  const caps = settings && settings.mode === 'live' && st && st.caps ? st.caps : null;
  if (!caps) return { risk: saved, caps: null, stage: null, capped: [] };
  const r = { ...saved };
  const num = (v) => Number(v);
  if (!(num(r.risk_pct) > 0)) r.risk_pct = Math.min(DEFAULT_RISK.risk_pct, caps.maxRiskPct);
  if (num(r.risk_pct) > caps.maxRiskPct) r.risk_pct = caps.maxRiskPct;
  if (!(num(r.max_leverage) >= 1)) r.max_leverage = 1;
  if (num(r.max_leverage) > caps.maxLeverage) r.max_leverage = caps.maxLeverage;
  if (!(num(r.default_leverage) >= 1)) r.default_leverage = 1;
  if (num(r.default_leverage) > num(r.max_leverage)) r.default_leverage = r.max_leverage;
  if (!(num(r.max_daily_loss_pct) > 0) || num(r.max_daily_loss_pct) > caps.maxDailyLossPct) r.max_daily_loss_pct = caps.maxDailyLossPct;
  const mp = num(r.max_positions);
  if (!(mp >= 1) || mp > caps.maxPositions || !Number.isInteger(mp)) r.max_positions = Math.min(caps.maxPositions, Math.max(1, Math.floor(mp) || 1));
  if (!(num(r.max_notional_usd) > 0) || num(r.max_notional_usd) > caps.maxNotionalUsd) r.max_notional_usd = caps.maxNotionalUsd;
  r.require_sl = true;
  const capped = ['risk_pct', 'max_leverage', 'max_notional_usd', 'max_positions', 'max_daily_loss_pct'].filter((k) => r[k] !== saved[k]);
  return { risk: r, caps, stage: st.live_stage || null, capped };
}

/**
 * What a place_order reply means. The command can succeed while the trade itself is refused: the worker re-checks
 * every order when it executes it and answers { status: 'blocked' | 'error' } — that must not read as "sent".
 */
export function orderOutcome(res, { side, asset, plan } = {}) {
  const label = `${side === 'short' ? 'Short' : 'Long'} ${asset}`;
  const status = res && res.status;
  const why = plan && Array.isArray(plan.blockers) && plan.blockers.length ? plan.blockers[0] : plan && plan.notes ? plan.notes : '';
  if (status === 'blocked') return { ok: false, tone: 'bad', message: `${label} was blocked when it was executed${why ? `: ${why}` : ' — see Bot activity for why'}.` };
  if (!status || status === 'error') return { ok: false, tone: 'bad', message: `${label} was not placed${why ? `: ${why}` : ' — see Bot activity for the reason'}.` };
  return { ok: true, tone: 'good', message: `${label} sent` };
}
