// Options hedges for futures plans + option-chain helpers. Pure (browser + Node).
// A hedge is a bought put (for longs) or call (for shorts) attached to a plan as `plan.hedge`.
// It is opened when the futures position fills (if enabled) and sold when the position closes.
import { MARKETS, roundToTick } from './markets.js';
import { blackScholes, parseOptionSymbol, suggestHedge } from './options.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;
const DAY = 864e5;

export const ACTIVE_PLAN = ['pending_approval', 'approved', 'placed', 'open'];
export const DEFAULT_HEDGE = { enabled: false, budget_pct: 0.5, strike: 'stop' };

/** Normalise Delta option tickers (or our synthetic rows) into a flat shape. */
export function chainRows(raw) {
  const out = [];
  for (const t of raw || []) {
    const meta = parseOptionSymbol(t.symbol);
    if (!meta) continue;
    const q = t.quotes || {};
    const g = t.greeks || {};
    const num = (x) => (x == null || x === '' ? null : Number(x));
    out.push({
      symbol: t.symbol, type: meta.type, asset: meta.asset, strike: meta.strike, expiry: meta.expiry,
      mark: num(t.mark_price), bid: num(q.best_bid), ask: num(q.best_ask),
      iv: num(q.mark_iv) != null ? (num(q.mark_iv) > 3 ? num(q.mark_iv) / 100 : num(q.mark_iv)) : null,
      delta: num(g.delta), gamma: num(g.gamma), theta: num(g.theta), vega: num(g.vega),
      oi: num(t.oi), volume: num(t.volume), synthetic: !!t.synthetic,
    });
  }
  return out;
}

/** Group normalised rows by expiry → [{ expiry, rows: [{ strike, call, put }] }] sorted. */
export function groupChain(rows) {
  const byExp = {};
  for (const r of rows) {
    const e = (byExp[r.expiry] ||= {});
    const s = (e[r.strike] ||= { strike: r.strike, call: null, put: null });
    s[r.type] = r;
  }
  return Object.keys(byExp).sort().map((expiry) => ({
    expiry,
    rows: Object.values(byExp[expiry]).sort((a, b) => a.strike - b.strike),
  }));
}

function ddmmyy(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}${p(d.getUTCMonth() + 1)}${String(d.getUTCFullYear()).slice(2)}`;
}

/** Expiries like Delta's: next three dailies + the next two Fridays, all at 12:00 UTC. */
export function syntheticExpiries(nowMs = Date.now()) {
  const out = new Set();
  const base = new Date(nowMs);
  base.setUTCHours(12, 0, 0, 0);
  if (base.getTime() <= nowMs + 3600e3) base.setTime(base.getTime() + DAY);
  for (let i = 0; i < 3; i++) out.add(base.getTime() + i * DAY);
  const fri = new Date(base);
  while (fri.getUTCDay() !== 5) fri.setTime(fri.getTime() + DAY);
  out.add(fri.getTime());
  out.add(fri.getTime() + 7 * DAY);
  return [...out].sort((a, b) => a - b).map((t) => new Date(t));
}

/** Black-Scholes priced chain shaped like Delta's /v2/tickers so the UI and demo work offline. */
export function syntheticChain(asset, spot, { nowMs = Date.now(), iv = 0.55, strikes = 9 } = {}) {
  const m = MARKETS[asset];
  if (!m || !m.options || !(spot > 0)) return [];
  const step = asset === 'BTC' ? 500 : asset === 'ETH' ? 25 : Math.max(1, Math.round(spot * 0.01));
  const atm = Math.round(spot / step) * step;
  const out = [];
  for (const exp of syntheticExpiries(nowMs)) {
    const T = (exp.getTime() - nowMs) / (365 * DAY);
    const width = Math.max(4, Math.round(strikes * Math.sqrt(Math.max(T * 365, 1) / 3)));
    for (let k = -width; k <= width; k++) {
      const K = atm + k * step;
      if (K <= 0) continue;
      const smile = iv + 1.2 * Math.log(K / spot) ** 2 * 10;
      for (const type of ['call', 'put']) {
        const bs = blackScholes({ type, S: spot, K, T, sigma: smile });
        const mark = Math.max(bs.price, spot * 0.00005);
        out.push({
          symbol: `${type === 'call' ? 'C' : 'P'}-${asset}-${K}-${ddmmyy(exp)}`,
          mark_price: String(r2(mark)), strike_price: String(K), contract_type: `${type}_options`,
          quotes: { best_bid: String(r2(mark * 0.97)), best_ask: String(r2(mark * 1.03)), mark_iv: String(r4(smile)) },
          greeks: { delta: String(r4(bs.delta)), gamma: String(bs.gamma), theta: String(r4(bs.theta)), vega: String(r4(bs.vega)) },
          oi: '0', volume: '0', synthetic: true,
        });
      }
    }
  }
  return out;
}

/** Build the hedge record once the option is bought. */
export function makeHedge(sug, { asset, mode = 'paper', now = new Date().toISOString(), fillPremium, iv, orderId = null } = {}) {
  const cv = (MARKETS[asset] || {}).contractValue || 1;
  const prem = Number(fillPremium) > 0 ? Number(fillPremium) : Number(sug.premium) || 0;
  return {
    symbol: sug.symbol, type: sug.type, strike: sug.strike, expiry: sug.expiry,
    contracts: sug.contracts, contract_value: cv, entry_premium: r4(prem), iv: iv || null,
    cost: r2(prem * sug.contracts * cv), status: 'open', mode, opened_at: now, order_id: orderId,
  };
}

/** Current premium of a hedge: chain mark if we have it, otherwise Black-Scholes / intrinsic. */
export function hedgeMark(hedge, { chain = null, spot, nowMs = Date.now() } = {}) {
  if (!hedge) return 0;
  const row = (chain || []).find((r) => r.symbol === hedge.symbol);
  const mark = row ? Number(row.mark_price ?? row.mark) : 0;
  if (mark > 0) return mark;
  const S = Number(spot) || 0;
  const T = (Date.parse(hedge.expiry) - nowMs) / (365 * DAY);
  if (!(S > 0)) return Number(hedge.entry_premium) || 0;
  if (T <= 0) return hedge.type === 'put' ? Math.max(0, hedge.strike - S) : Math.max(0, S - hedge.strike);
  return blackScholes({ type: hedge.type, S, K: hedge.strike, T, sigma: hedge.iv || 0.55 }).price;
}

export const hedgePnl = (hedge, mark) => (hedge ? (Number(mark) - Number(hedge.entry_premium)) * hedge.contracts * hedge.contract_value : 0);

export function closeHedge(hedge, exitPremium, { now = new Date().toISOString(), reason = 'position_closed', fee = 0 } = {}) {
  const pnl = r2(hedgePnl(hedge, exitPremium) - (Number(fee) || 0));
  return { hedge: { ...hedge, status: 'closed', exit_premium: r4(exitPremium), closed_at: now, pnl, close_reason: reason }, pnl };
}

/** True when a plan's futures leg is done but its hedge is still open (→ sell the option). */
export const hedgeNeedsClose = (plan, nowMs = Date.now()) => !!(plan && plan.hedge && plan.hedge.status === 'open'
  && (!ACTIVE_PLAN.includes(plan.status) || Date.parse(plan.hedge.expiry) <= nowMs));

/** True when a plan just became an open position and should get a protective option. */
export const wantsHedge = (prev, next, hedgeSettings) => !!(hedgeSettings && hedgeSettings.enabled
  && next && next.status === 'open' && (!prev || prev.status !== 'open') && !next.hedge
  && MARKETS[next.asset] && MARKETS[next.asset].options);

/**
 * Decide the hedge for a plan. Returns { suggestion } or { skip: reason }.
 * `force` ignores the budget (an explicit "Protect" click).
 */
export function planHedge(plan, chain, { hedgeSettings = DEFAULT_HEDGE, equity = 0, nowMs = Date.now(), force = false } = {}) {
  const m = MARKETS[plan.asset];
  if (!m || !m.options) return { skip: `${plan.asset} has no options on Delta` };
  const h = { ...DEFAULT_HEDGE, ...(hedgeSettings || {}) };
  const sug = suggestHedge(plan, chain, { budgetPct: h.budget_pct, equity, strikeAt: h.strike, nowMs });
  if (!sug) return { skip: 'No suitable option found in the chain' };
  if (!(sug.premium > 0)) return { skip: `No price for ${sug.symbol}` };
  if (!force && !sug.withinBudget) return { skip: `Hedge ${sug.symbol} costs $${sug.cost.toFixed(2)} — over your ${h.budget_pct}% budget ($${sug.budget.toFixed(2)})`, suggestion: sug };
  return { suggestion: sug };
}

/** Delta options are BTC/ETH only; tick for premiums. */
export const optionTick = (asset) => (asset === 'BTC' ? 0.5 : 0.05);
export const roundPremium = (asset, p) => roundToTick(p, optionTick(asset));
