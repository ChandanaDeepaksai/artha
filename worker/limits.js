// Platform hard limits for live trading. The worker enforces them on every settings load, whatever
// the browser (or a direct database write) stored, so a compromised session, a bug in the UI or a
// typo can never configure live risk beyond what the operator of this deployment allows.
// Operators can lower or raise them with HARD_MAX_* environment variables on the worker.
import { MARKETS } from '../public/trade/js/core/markets.js';
import { DEFAULT_RISK } from '../public/trade/js/core/risk.js';

export const HARD_LIMIT_DEFAULTS = Object.freeze({
  maxRiskPct: 2, // % of equity at risk per trade
  maxLeverage: 20,
  maxDailyLossPct: 10, // daily loss that trips the kill switch
  maxPositions: 5,
  maxNotionalUsd: 10000, // per trade; live trading never runs without a finite cap
});

const ENV_KEYS = {
  maxRiskPct: 'HARD_MAX_RISK_PCT',
  maxLeverage: 'HARD_MAX_LEVERAGE',
  maxDailyLossPct: 'HARD_MAX_DAILY_LOSS_PCT',
  maxPositions: 'HARD_MAX_POSITIONS',
  maxNotionalUsd: 'HARD_MAX_NOTIONAL_USD',
};

/** Reads HARD_MAX_* overrides; anything missing, non-numeric or non-positive keeps the default. */
export function hardLimitsFromEnv(env = {}) {
  const out = {};
  for (const [key, name] of Object.entries(ENV_KEYS)) {
    const v = Number(env[name]);
    out[key] = Number.isFinite(v) && v > 0 ? v : HARD_LIMIT_DEFAULTS[key];
  }
  return Object.freeze(out);
}

/**
 * Canary caps: the first weeks of real-money trading run with tiny, fixed limits (one position, $100
 * notional, 3x, 0.5% risk, 3% daily loss). CANARY_MAX_* variables can only LOWER them. Leaving the
 * canary needs LIVE_STAGE=full, set deliberately by the operator after the canary review.
 */
export const CANARY_LIMITS = Object.freeze({ maxRiskPct: 0.5, maxLeverage: 3, maxDailyLossPct: 3, maxPositions: 1, maxNotionalUsd: 100 });
const CANARY_ENV_KEYS = {
  maxRiskPct: 'CANARY_MAX_RISK_PCT', maxLeverage: 'CANARY_MAX_LEVERAGE', maxDailyLossPct: 'CANARY_MAX_DAILY_LOSS_PCT',
  maxPositions: 'CANARY_MAX_POSITIONS', maxNotionalUsd: 'CANARY_MAX_NOTIONAL_USD',
};

/** The exact value LIVE_TRADING_CONFIRM must have before real-money (prod) orders are allowed. */
export const PROD_CONFIRM_PHRASE = 'I-ACCEPT-REAL-MONEY-RISK';

/**
 * Decide whether this worker may send live orders, and with which caps.
 * Returns { liveTrading, stage, limits, problems } — `problems` explains every reason live orders stay off.
 *  - testnet: LIVE_TRADING=true is enough (test money); stage "testnet", HARD_MAX_* caps.
 *  - prod:    LIVE_TRADING=true AND LIVE_TRADING_CONFIRM=I-ACCEPT-REAL-MONEY-RISK; stage "canary" (default,
 *             CANARY_LIMITS) or "full" (HARD_MAX_* caps) — never above the hard caps.
 */
export function liveConfigFromEnv(env = {}, deltaEnv = 'prod') {
  const hard = hardLimitsFromEnv(env);
  const wantsLive = String(env.LIVE_TRADING || '').toLowerCase() === 'true';
  const problems = [];
  if (deltaEnv === 'testnet') {
    return { liveTrading: wantsLive, stage: 'testnet', limits: hard, problems: wantsLive ? [] : ['LIVE_TRADING is not "true"'] };
  }
  const stageRaw = String(env.LIVE_STAGE || 'canary').toLowerCase();
  const stage = stageRaw === 'full' ? 'full' : 'canary';
  if (stageRaw !== 'canary' && stageRaw !== 'full') problems.push(`LIVE_STAGE "${env.LIVE_STAGE}" is not "canary" or "full" — using canary`);
  let limits = hard;
  if (stage === 'canary') {
    const out = {};
    for (const [key, base] of Object.entries(CANARY_LIMITS)) {
      const v = Number(env[CANARY_ENV_KEYS[key]]);
      const canary = Number.isFinite(v) && v > 0 ? Math.min(v, base) : base;
      out[key] = Math.min(canary, hard[key]);
    }
    limits = Object.freeze(out);
  }
  let liveTrading = wantsLive;
  if (!wantsLive) problems.push('LIVE_TRADING is not "true"');
  if (wantsLive && env.LIVE_TRADING_CONFIRM !== PROD_CONFIRM_PHRASE) {
    liveTrading = false;
    problems.push(`real-money orders need LIVE_TRADING_CONFIRM=${PROD_CONFIRM_PHRASE} on the worker`);
  }
  return { liveTrading, stage, limits, problems };
}

const NUMERIC = ['risk_pct', 'max_leverage', 'default_leverage', 'max_positions', 'max_daily_loss_pct', 'max_notional_usd',
  'max_chase_pct', 'min_confidence', 'min_confluence', 'entry_timeout_min', 'max_tweet_age_min', 'slippage_bps', 'taker_fee', 'maker_fee'];

/**
 * Sanitize a merged risk object. Invalid numbers fall back to defaults in every mode; in live mode
 * the platform caps apply too. Returns { risk, clamped } where clamped lists human-readable changes.
 */
export function enforceHardLimits(risk, limits = HARD_LIMIT_DEFAULTS, mode = 'paper') {
  const r = { ...DEFAULT_RISK, ...(risk || {}) };
  const clamped = [];
  const fix = (key, value, why) => {
    clamped.push(`${key} ${JSON.stringify(r[key])} → ${JSON.stringify(value)} (${why})`);
    r[key] = value;
  };
  for (const key of NUMERIC) {
    const v = r[key];
    if (v == null || v === '' || typeof v === 'boolean' || Array.isArray(v) || !Number.isFinite(Number(v)) || Number(v) < 0) fix(key, DEFAULT_RISK[key], 'invalid value');
    else r[key] = Number(v);
  }
  if (r.min_confidence > 1) fix('min_confidence', 1, 'confidence is a 0–1 fraction');
  if (!Array.isArray(r.allowed_assets)) fix('allowed_assets', [...DEFAULT_RISK.allowed_assets], 'invalid value');
  else {
    const known = r.allowed_assets.filter((a) => typeof a === 'string' && MARKETS[a]);
    if (known.length !== r.allowed_assets.length) fix('allowed_assets', [...new Set(known)], 'unknown markets removed');
  }
  const split = Array.isArray(r.tp_split) ? r.tp_split.map(Number) : null;
  if (!split || !split.length || split.some((x) => !Number.isFinite(x) || x < 0) || split.reduce((a, x) => a + x, 0) > 100.0001) {
    fix('tp_split', [...DEFAULT_RISK.tp_split], 'targets must split at most 100% of the position');
  }
  for (const key of ['require_sl', 'breakeven_after_tp1', 'cancel_closes_open', 'follow_updates']) {
    if (typeof r[key] !== 'boolean') fix(key, DEFAULT_RISK[key], 'invalid value');
  }
  if (!['mid', 'edge'].includes(r.zone_entry)) fix('zone_entry', DEFAULT_RISK.zone_entry, 'invalid value');
  if (mode !== 'live') return { risk: r, clamped };

  // ---- live-only platform caps ----
  if (!(r.risk_pct > 0)) fix('risk_pct', Math.min(DEFAULT_RISK.risk_pct, limits.maxRiskPct), 'must be positive');
  if (r.risk_pct > limits.maxRiskPct) fix('risk_pct', limits.maxRiskPct, `platform maximum ${limits.maxRiskPct}% per trade`);
  if (!(r.max_leverage >= 1)) fix('max_leverage', 1, 'must be at least 1x');
  if (r.max_leverage > limits.maxLeverage) fix('max_leverage', limits.maxLeverage, `platform maximum ${limits.maxLeverage}x`);
  if (!(r.default_leverage >= 1)) fix('default_leverage', 1, 'must be at least 1x');
  if (r.default_leverage > r.max_leverage) fix('default_leverage', r.max_leverage, 'cannot exceed max leverage');
  if (!(r.max_daily_loss_pct > 0) || r.max_daily_loss_pct > limits.maxDailyLossPct) fix('max_daily_loss_pct', limits.maxDailyLossPct, `platform maximum ${limits.maxDailyLossPct}% daily loss`);
  if (!(r.max_positions >= 1) || r.max_positions > limits.maxPositions || !Number.isInteger(r.max_positions)) {
    fix('max_positions', Math.min(limits.maxPositions, Math.max(1, Math.floor(r.max_positions) || 1)), `platform maximum ${limits.maxPositions} positions`);
  }
  if (!(r.max_notional_usd > 0) || r.max_notional_usd > limits.maxNotionalUsd) fix('max_notional_usd', limits.maxNotionalUsd, `live trading always has a notional cap (platform maximum $${limits.maxNotionalUsd})`);
  if (r.require_sl !== true) fix('require_sl', true, 'a stop loss is mandatory in live mode');
  return { risk: r, clamped };
}
