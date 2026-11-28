// Options maths: Black-Scholes, payoff curves, strategy presets and hedge suggestions. Pure.
import { MARKETS } from './markets.js';

/** 'C-BTC-58200-011226' → { type:'call', asset:'BTC', strike:58200, expiry:'2026-12-01T12:00:00Z' } */
export function parseOptionSymbol(sym) {
  const m = /^([CP])-([A-Z]+)-(\d+(?:\.\d+)?)-(\d{2})(\d{2})(\d{2})$/.exec(String(sym || ''));
  if (!m) return null;
  return {
    type: m[1] === 'C' ? 'call' : 'put',
    asset: m[2],
    strike: Number(m[3]),
    expiry: `20${m[6]}-${m[5]}-${m[4]}T12:00:00Z`,
  };
}

function erf(x) {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}
export const normCdf = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
const normPdf = (x) => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);

/** Black-Scholes price & greeks. T in years, sigma as decimal (0.6 = 60%). */
export function blackScholes({ type, S, K, T, sigma, r = 0 }) {
  if (!(S > 0) || !(K > 0)) return { price: 0, delta: 0, gamma: 0, theta: 0, vega: 0 };
  if (!(T > 0) || !(sigma > 0)) {
    const intrinsic = type === 'call' ? Math.max(0, S - K) : Math.max(0, K - S);
    return { price: intrinsic, delta: type === 'call' ? (S > K ? 1 : 0) : (S < K ? -1 : 0), gamma: 0, theta: 0, vega: 0 };
  }
  const sq = sigma * Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / sq;
  const d2 = d1 - sq;
  const disc = Math.exp(-r * T);
  const price = type === 'call' ? S * normCdf(d1) - K * disc * normCdf(d2) : K * disc * normCdf(-d2) - S * normCdf(-d1);
  const delta = type === 'call' ? normCdf(d1) : normCdf(d1) - 1;
  const gamma = normPdf(d1) / (S * sq);
  const vega = (S * normPdf(d1) * Math.sqrt(T)) / 100;
  const theta = (-(S * normPdf(d1) * sigma) / (2 * Math.sqrt(T)) - (type === 'call' ? 1 : -1) * r * K * disc * normCdf(type === 'call' ? d2 : -d2)) / 365;
  return { price, delta, gamma, theta, vega };
}

/**
 * legs: [{ kind:'future'|'call'|'put', side:'long'|'short', qty (underlying units), strike, premium (per unit), entry (futures), iv, expiry }]
 * Returns P&L in USD at expiry for underlying price S.
 */
export function legPnl(leg, S) {
  const s = leg.side === 'long' ? 1 : -1;
  const q = Number(leg.qty) || 0;
  if (leg.kind === 'future') return (S - Number(leg.entry)) * s * q;
  const intrinsic = leg.kind === 'call' ? Math.max(0, S - leg.strike) : Math.max(0, leg.strike - S);
  return (intrinsic - (Number(leg.premium) || 0)) * s * q;
}

export const payoffAt = (legs, S) => legs.reduce((a, l) => a + legPnl(l, S), 0);

/** Mark-to-model P&L before expiry using Black-Scholes with each leg's IV. */
export function valueNow(legs, S, nowMs = Date.now()) {
  return legs.reduce((a, l) => {
    const s = l.side === 'long' ? 1 : -1;
    const q = Number(l.qty) || 0;
    if (l.kind === 'future') return a + (S - l.entry) * s * q;
    const T = Math.max(0, (Date.parse(l.expiry) - nowMs) / (365 * 864e5));
    const v = blackScholes({ type: l.kind, S, K: l.strike, T, sigma: l.iv || 0.6 }).price;
    return a + (v - (Number(l.premium) || 0)) * s * q;
  }, 0);
}

export function payoffCurve(legs, lo, hi, points = 160, nowMs) {
  const out = [];
  for (let i = 0; i <= points; i++) {
    const S = lo + ((hi - lo) * i) / points;
    out.push({ S, expiry: payoffAt(legs, S), now: nowMs != null ? valueNow(legs, S, nowMs) : null });
  }
  return out;
}

export function strategyMetrics(legs, spot) {
  const lo = spot * 0.4;
  const hi = spot * 1.8;
  const curve = payoffCurve(legs, lo, hi, 700);
  const vals = curve.map((p) => p.expiry);
  const breakevens = [];
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if ((a.expiry <= 0 && b.expiry > 0) || (a.expiry >= 0 && b.expiry < 0)) {
      breakevens.push(a.S + ((b.S - a.S) * (0 - a.expiry)) / (b.expiry - a.expiry || 1));
    }
  }
  // unbounded if slope at edges is non-zero
  const slopeHi = curve[curve.length - 1].expiry - curve[curve.length - 2].expiry;
  const slopeLo = curve[1].expiry - curve[0].expiry;
  const netPremium = legs.filter((l) => l.kind !== 'future').reduce((a, l) => a + (l.side === 'long' ? -1 : 1) * (l.premium || 0) * (l.qty || 0), 0);
  const netDelta = legs.reduce((a, l) => {
    const s = l.side === 'long' ? 1 : -1;
    if (l.kind === 'future') return a + s * l.qty;
    const T = Math.max(1 / 365, (Date.parse(l.expiry) - Date.now()) / (365 * 864e5));
    return a + s * l.qty * blackScholes({ type: l.kind, S: spot, K: l.strike, T, sigma: l.iv || 0.6 }).delta;
  }, 0);
  return {
    maxProfit: slopeHi > 1e-9 || slopeLo < -1e-9 ? Infinity : Math.max(...vals),
    maxLoss: slopeHi < -1e-9 || slopeLo > 1e-9 ? -Infinity : Math.min(...vals),
    breakevens: breakevens.map((b) => Math.round(b * 100) / 100),
    netPremium,
    netDelta,
  };
}

/** Pick the nearest-expiry option of `type` with strike closest to `target`, expiring after `minHours`. */
export function pickOption(chain, type, target, minHours = 20, nowMs = Date.now()) {
  const list = chain
    .map((o) => ({ ...o, meta: o.meta || parseOptionSymbol(o.symbol) }))
    .filter((o) => o.meta && o.meta.type === type && Date.parse(o.meta.expiry) - nowMs > minHours * 3600e3);
  if (!list.length) return null;
  const firstExpiry = list.map((o) => o.meta.expiry).sort()[0];
  const sameExpiry = list.filter((o) => o.meta.expiry === firstExpiry);
  return sameExpiry.sort((a, b) => Math.abs(a.meta.strike - target) - Math.abs(b.meta.strike - target))[0];
}

/**
 * Protective hedge for a futures plan: put below a long's stop / call above a short's stop.
 * chain rows: { symbol, mark_price, iv?, meta? }. Returns null when the asset has no options.
 */
export function suggestHedge(plan, chain, { budgetPct = 0.5, equity = 0, strikeAt = 'stop', nowMs = Date.now() } = {}) {
  const m = MARKETS[plan.asset];
  if (!m || !m.options || !chain || !chain.length) return null;
  const entry = Number(plan.entry_fill) || Number(plan.entry_high) || Number(plan.entry_low);
  const qty = (Number(plan.size_contracts) || 0) * m.contractValue;
  if (!(entry > 0) || !(qty > 0)) return null;
  const type = plan.side === 'long' ? 'put' : 'call';
  const target = strikeAt === 'atm' ? entry : Number(plan.stop_loss) || entry * (plan.side === 'long' ? 0.95 : 1.05);
  const opt = pickOption(chain, type, target, 20, nowMs);
  if (!opt) return null;
  const premium = Number(opt.mark_price) || 0;
  const contracts = Math.max(1, Math.round(qty / m.contractValue));
  const cost = premium * contracts * m.contractValue;
  const budget = equity * (budgetPct / 100);
  return {
    symbol: opt.symbol, type, strike: opt.meta.strike, expiry: opt.meta.expiry, premium, contracts, cost,
    withinBudget: budget <= 0 || cost <= budget, budget,
    note: plan.side === 'long'
      ? `Put at ${opt.meta.strike} caps the loss if price gaps below your stop`
      : `Call at ${opt.meta.strike} caps the loss if price squeezes above your stop`,
  };
}

/** Preset strategies → legs. chainPick(type, strike) returns { symbol, premium, iv, expiry, strike }. */
export function buildStrategy(id, { spot, qty, chainPick, futureEntry }) {
  const atm = chainPick('call', spot);
  const step = Math.max(1, Math.round(spot * 0.03));
  const L = (kind, side, o) => ({ kind, side, qty, strike: o.strike, premium: o.premium, iv: o.iv, expiry: o.expiry, symbol: o.symbol });
  switch (id) {
    case 'protective_put': return [{ kind: 'future', side: 'long', qty, entry: futureEntry || spot }, L('put', 'long', chainPick('put', spot - step))];
    case 'protective_call': return [{ kind: 'future', side: 'short', qty, entry: futureEntry || spot }, L('call', 'long', chainPick('call', spot + step))];
    case 'collar': return [{ kind: 'future', side: 'long', qty, entry: futureEntry || spot }, L('put', 'long', chainPick('put', spot - step)), L('call', 'short', chainPick('call', spot + step * 1.5))];
    case 'long_straddle': return [L('call', 'long', atm), L('put', 'long', chainPick('put', spot))];
    case 'long_strangle': return [L('call', 'long', chainPick('call', spot + step)), L('put', 'long', chainPick('put', spot - step))];
    case 'bull_call_spread': return [L('call', 'long', atm), L('call', 'short', chainPick('call', spot + step * 2))];
    case 'bear_put_spread': return [L('put', 'long', chainPick('put', spot)), L('put', 'short', chainPick('put', spot - step * 2))];
    default: return [];
  }
}

export const STRATEGIES = [
  { id: 'protective_put', label: 'Long futures + protective put', note: 'Upside of a long with a floor on losses' },
  { id: 'protective_call', label: 'Short futures + protective call', note: 'Short with a ceiling on losses' },
  { id: 'collar', label: 'Collar', note: 'Long + put, financed by selling a call' },
  { id: 'long_straddle', label: 'Long straddle', note: 'Profit from a big move either way' },
  { id: 'long_strangle', label: 'Long strangle', note: 'Cheaper big-move bet with OTM options' },
  { id: 'bull_call_spread', label: 'Bull call spread', note: 'Defined-risk bullish' },
  { id: 'bear_put_spread', label: 'Bear put spread', note: 'Defined-risk bearish' },
];
