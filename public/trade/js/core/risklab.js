// Artha Trade — risk lab maths for the Performance page: a Monte Carlo of your next N trades (bootstrapped from your own
// closed trades), Kelly sizing, the System Quality Number, streaks and the underwater (drawdown) curve.
//
// Pure ES module (no DOM, no network, no clock unless you pass `now`) — runs in the browser and in Node.
// Conventions
//   • Ratios are fractions (0.02 = 2 %) unless a name ends in Pct. R = realized P&L ÷ the trade's planned risk (risk_usd).
//   • Deterministic: the simulation draws from a seeded PRNG and, unless you pass a seed, the seed is a hash of the
//     inputs — the same trades always give the same picture.
//   • Nothing throws on short or malformed input: you get null (or an empty structure) instead.

export const MIN_TRADES = 8;
export const PCTS = [5, 25, 50, 75, 95];
const DAY_MS = 864e5;
const EPS = 1e-9;
const MINUS = '\u2212';

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const meanOf = (xs) => (xs.length ? sum(xs) / xs.length : null);
function sdOf(xs) {
  if (xs.length < 2) return null;
  const m = meanOf(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}
const clampInt = (v, lo, hi, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

// ------------------------------------------------------------------------------------------------ formatting

/** 0.1123 → '11%', 0.0275 → '2.8%', 0.004 → '0.4%' (one decimal under 10 %). */
export function pctText(x) {
  const v = (Number(x) || 0) * 100;
  const a = Math.abs(v);
  const s = a >= 9.95 ? a.toFixed(0) : a.toFixed(1).replace(/\.0$/, '');
  return `${v < 0 && s !== '0' ? MINUS : ''}${s}%`;
}

/** Probability for people: '<1%', '7%', '>99%' (one decimal between 1 % and 10 % when it matters). */
export function probText(p) {
  const v = Number(p) || 0;
  if (v <= 0) return '0%';
  if (v >= 1) return '100%';
  if (v < 0.01) return '<1%';
  if (v > 0.99) return '>99%';
  return pctText(v);
}

/** 'once in a while' style odds: 0.08 → '1 in 12'. */
export function oneIn(p) {
  const v = Number(p) || 0;
  if (v <= 0) return 'none';
  if (v >= 0.5) return `${Math.round(v * 10)} in 10`;
  return `1 in ${Math.max(2, Math.round(1 / v))}`;
}

/** Your risk setting (already in %): 1 → '1%', 1.25 → '1.25%'. */
export const riskText = (riskPct) => `${+(Number(riskPct) || 0).toFixed(2)}%`;

// ------------------------------------------------------------------------------------------------ randomness

/** Small, fast, well-mixed 32-bit PRNG (mulberry32): () → [0, 1). Same seed → same sequence. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a hash of any JSON-able inputs → an unsigned 32-bit seed. */
export function seedFrom(...parts) {
  const s = JSON.stringify(parts);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Linear-interpolated quantile (q in 0…1) of an ascending-sorted array — the PERCENTILE.INC rule. */
export function quantile(sorted, q) {
  const n = sorted ? sorted.length : 0;
  if (!n) return null;
  const h = (n - 1) * Math.min(1, Math.max(0, Number(q) || 0));
  const lo = Math.floor(h);
  const hi = Math.min(n - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (h - lo);
}

// ------------------------------------------------------------------------------------------------ trades → returns

/** Closed trades (same rule as stats.js: closed, or cancelled with realized P&L), oldest close first. */
export function closedTrades(plans) {
  return (plans || []).filter((p) => p && (p.status === 'closed' || (p.status === 'cancelled' && p.realized_pnl)))
    .sort((a, b) => String(a.closed_at).localeCompare(String(b.closed_at)));
}

/** R-multiple of a trade (realized P&L ÷ planned risk), or null without a risk figure. */
export function rMultiple(p) {
  const risk = Number(p && p.risk_usd);
  return risk > 0 ? (Number(p.realized_pnl) || 0) / risk : null;
}

function toMs(t) {
  if (typeof t === 'number') return Number.isFinite(t) ? (Math.abs(t) < 1e11 ? t * 1000 : t) : null;
  if (typeof t === 'string' && t) { const ms = Date.parse(t); return Number.isFinite(ms) ? ms : null; }
  if (t && typeof t === 'object' && isNum(t.year)) return Date.UTC(t.year, (t.month || 1) - 1, t.day || 1);
  return null;
}
const dayOf = (t) => { const ms = toMs(t); return ms == null ? null : new Date(ms).toISOString().slice(0, 10); };

/** [{ date | time, equity | value }] → [['YYYY-MM-DD', equity]] sorted, last value per day, positives only. */
function historyIndex(rows) {
  const m = new Map();
  for (const r of rows || []) {
    const d = r ? dayOf(r.date != null ? r.date : r.time) : null;
    const v = Number(r && (r.equity != null ? r.equity : r.value));
    if (d && v > 0) m.set(d, v);
  }
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

/** The last snapshot strictly before `day` (that day's own snapshot already includes the trade). */
function equityBefore(hist, day) {
  if (!day) return null;
  let lo = 0;
  let hi = hist.length - 1;
  let ans = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (hist[mid][0] < day) { ans = hist[mid][1]; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/**
 * Each closed trade's result as a fraction of account equity at the time:
 *   • startEquity > 0 → equity is rebuilt trade by trade (start + every earlier P&L);
 *   • else equityHistory [{ date, equity }] (e.g. daily account snapshots) → the last snapshot before the trade closed;
 *   • otherwise (or when that base is missing) → R-multiple × riskPct (your current risk per trade).
 * → { n, returns, rs, source: 'equity' | 'r' | 'mixed' | null, fromEquity, fromR, skipped }
 */
export function tradeReturns(plans, { startEquity = 0, equityHistory = null, riskPct = 1 } = {}) {
  const closed = closedTrades(plans);
  const hist = historyIndex(equityHistory);
  const riskF = Math.max(0, Number(riskPct) || 0) / 100;
  let eq = Number(startEquity) || 0;
  const rebuild = eq > 0;
  const returns = [];
  const rs = [];
  let fromEquity = 0;
  let fromR = 0;
  let skipped = 0;
  for (const p of closed) {
    const pnl = Number(p.realized_pnl) || 0;
    const r = rMultiple(p);
    if (r != null) rs.push(r);
    const base = rebuild ? eq : hist.length ? equityBefore(hist, dayOf(p.closed_at)) : null;
    if (base > 0) { returns.push(pnl / base); fromEquity += 1; }
    else if (r != null && riskF > 0) { returns.push(r * riskF); fromR += 1; }
    else skipped += 1;
    if (rebuild) eq += pnl;
  }
  const source = !returns.length ? null : !fromR ? 'equity' : !fromEquity ? 'r' : 'mixed';
  return { n: closed.length, returns, rs, source, fromEquity, fromR, skipped };
}

// ------------------------------------------------------------------------------------------------ Monte Carlo

/**
 * Bootstrap Monte Carlo: `paths` futures of `trades` trades each, every trade drawn at random (with replacement) from
 * `returns` (fractions of equity). Equity compounds and can't fall below zero. Values are multiples of the start
 * (1 = where you are now); multiply by your equity for dollars.
 * → { trades, paths, seed, samples, bands: [{ t, p5, p25, p50, p75, p95 }], final: { p5 … p95, mean }, medianFinal,
 *     pDrawdown (share of paths whose peak-to-trough drop reaches ddAt), pBelowStart (end below the start),
 *     riskOfRuin (equity touches (1 − ruinAt) × start at any point), maxDd: { p50, p95 }, ddAt, ruinAt } | null
 */
export function monteCarlo(returns, { trades = 100, paths = 1000, seed, ddAt = 0.2, ruinAt = 0.5 } = {}) {
  const pool = (returns || []).map(Number).filter(isNum);
  if (!pool.length) return null;
  const N = clampInt(trades, 1, 2000, 100);
  const P = clampInt(paths, 1, 20000, 1000);
  const s = seed == null ? seedFrom('mc', pool, N, P, ddAt, ruinAt) : Number(seed) >>> 0;
  const rnd = mulberry32(s);
  const k = pool.length;
  const cols = Array.from({ length: N + 1 }, () => new Float64Array(P));
  const maxDds = new Float64Array(P);
  const ruinLevel = 1 - ruinAt;
  let ruined = 0;
  let deep = 0;
  let below = 0;
  for (let j = 0; j < P; j++) {
    let eq = 1;
    let peak = 1;
    let mdd = 0;
    let ruin = false;
    cols[0][j] = 1;
    for (let t = 1; t <= N; t++) {
      eq *= 1 + pool[Math.floor(rnd() * k)];
      if (!(eq > 0)) eq = 0;
      if (eq > peak) peak = eq;
      const dd = 1 - eq / peak;
      if (dd > mdd) mdd = dd;
      if (eq <= ruinLevel + EPS) ruin = true;
      cols[t][j] = eq;
    }
    maxDds[j] = mdd;
    if (ruin) ruined += 1;
    if (mdd >= ddAt - EPS) deep += 1;
    if (eq < 1 - EPS) below += 1;
  }
  const qs = PCTS.map((p) => p / 100);
  const bands = cols.map((col, t) => {
    const sorted = col.slice().sort();
    const b = { t };
    PCTS.forEach((p, i) => { b[`p${p}`] = quantile(sorted, qs[i]); });
    return b;
  });
  const last = cols[N];
  const final = { ...bands[N], mean: sum(Array.from(last)) / P };
  delete final.t;
  const dds = maxDds.slice().sort();
  return {
    trades: N, paths: P, seed: s, samples: k, ddAt, ruinAt,
    bands, final, medianFinal: final.p50,
    pDrawdown: deep / P, pBelowStart: below / P, riskOfRuin: ruined / P,
    maxDd: { p50: quantile(dds, 0.5), p95: quantile(dds, 0.95) },
  };
}

// ------------------------------------------------------------------------------------------------ Kelly

/**
 * Kelly fraction for win probability `winRate` and payoff ratio `payoff` (average win ÷ average loss):
 * f* = W − (1 − W) / R. No edge (f* ≤ 0) → full = 0 and edge = false. No losses at all → noLosses (Kelly says 100 %).
 */
export function kelly(winRate, payoff) {
  const W = Number(winRate);
  const R = Number(payoff);
  const none = { raw: null, full: 0, half: 0, quarter: 0, edge: false, noLosses: false, winRate: winRate != null && isNum(W) ? W : null, payoff: isNum(R) ? R : null };
  if (winRate == null || payoff == null || !isNum(W) || W < 0 || W > 1 || Number.isNaN(R)) return none;
  if (W === 1 || R === Infinity) return { ...none, raw: 1, full: 1, half: 0.5, quarter: 0.25, edge: true, noLosses: true, payoff: R };
  if (!(R > 0)) return { ...none, raw: W > 0 ? -Infinity : -1, payoff: R };
  const raw = W - (1 - W) / R;
  const full = raw > 0 ? raw : 0;
  return { raw, full, half: full / 2, quarter: full / 4, edge: raw > 0, noLosses: false, winRate: W, payoff: R };
}

/** Plain-English sizing note comparing Kelly with your risk per trade (riskPct in %). → { tone, verdict, text } */
export function kellyAdvice(k, riskPct) {
  const you = `You risk ${riskText(riskPct)}.`;
  if (!k || k.raw == null) return { tone: 'info', verdict: 'unknown', text: `Not enough wins and losses to size from yet. ${you}` };
  if (k.noLosses) return { tone: 'info', verdict: 'no-losses', text: `No losing trades yet, so Kelly can’t size this — it would say “bet everything”, which no one should. ${you}` };
  if (!k.edge) return { tone: 'bad', verdict: 'no-edge', text: `Kelly says 0% — no edge yet: at this win rate the winners don’t pay for the losers. ${you}` };
  const head = `Full Kelly says ${pctText(k.full)} — most traders use ¼ Kelly: ~${pctText(k.quarter)} per trade. ${you}`;
  const r = (Number(riskPct) || 0) / 100;
  if (r > k.full + EPS) return { tone: 'bad', verdict: 'over', text: `${head} That’s more than full Kelly — betting that big tends to shrink an account even when the edge is real.` };
  if (r > k.half + EPS) return { tone: 'warn', verdict: 'aggressive', text: `${head} That’s above ½ Kelly, so expect deep swings.` };
  if (r > k.quarter + EPS) return { tone: 'info', verdict: 'between', text: `${head} That sits between ¼ and ½ Kelly — the bold side of normal.` };
  return { tone: 'good', verdict: 'within', text: `${head} That’s inside ¼ Kelly — a cautious size for this edge.` };
}

// ------------------------------------------------------------------------------------------------ SQN & streaks

/**
 * System Quality Number (Van Tharp): √n × mean(R) ÷ sd(R), sample sd. n is capped at `capN` (100) as Tharp does, so a
 * long history doesn't inflate the score. null for fewer than 2 trades or identical results.
 */
export function sqn(rs, { capN = 100 } = {}) {
  const v = (rs || []).map(Number).filter(isNum);
  if (v.length < 2) return null;
  const sd = sdOf(v);
  if (!(sd > EPS)) return null;
  const n = capN ? Math.min(v.length, capN) : v.length;
  return (Math.sqrt(n) * meanOf(v)) / sd;
}

export const SQN_BANDS = [
  { min: -Infinity, key: 'losing', label: 'Losing', tone: 'down', text: 'On average the trades lose money — no position size can fix that.' },
  { min: 0, key: 'poor', label: 'Poor', tone: 'down', text: 'Results are noisy next to the edge — a few lucky trades could explain them.' },
  { min: 1.6, key: 'below', label: 'Below average', tone: 'amber', text: 'There may be an edge, but it’s thin compared with the swings.' },
  { min: 2, key: 'average', label: 'Average', tone: 'blue', text: 'A workable system: the edge shows through the noise.' },
  { min: 2.5, key: 'good', label: 'Good', tone: 'up', text: 'A solid edge for how much results vary.' },
  { min: 3, key: 'excellent', label: 'Excellent', tone: 'up', text: 'Strong and consistent — keep checking it holds as trades pile up.' },
  { min: 5, key: 'superb', label: 'Superb', tone: 'up', text: 'Rare territory — make sure it isn’t a short lucky run.' },
  { min: 7, key: 'grail', label: 'Holy grail?', tone: 'amber', text: 'Unusually high — double-check the data and give it more trades before trusting it.' },
];

/** The SQN band for a score (null → null). Bands: < 0 losing, < 1.6 poor, < 2 below average, < 2.5 average, < 3 good, < 5 excellent, < 7 superb. */
export function sqnBand(x) {
  if (!isNum(x)) return null;
  let band = SQN_BANDS[0];
  for (const b of SQN_BANDS) if (x >= b.min) band = b;
  return band;
}

/** Longest winning / losing runs; break-even trades neither extend nor break a streak (same rule as stats.js). */
export function streaks(pnls) {
  let run = 0;
  let last = 0;
  let longestWin = 0;
  let longestLoss = 0;
  for (const x of pnls || []) {
    const sgn = x > 0 ? 1 : x < 0 ? -1 : 0;
    if (!sgn) continue;
    run = sgn === last ? run + 1 : 1;
    last = sgn;
    if (sgn > 0) longestWin = Math.max(longestWin, run);
    else longestLoss = Math.max(longestLoss, run);
  }
  return { longestWin, longestLoss, current: last ? { kind: last > 0 ? 'win' : 'loss', count: run } : null };
}

// ------------------------------------------------------------------------------------------------ the whole lab

/**
 * Everything the Risk lab panel shows. Needs `minTrades` closed trades (8); below that → { enough: false, need }.
 * opts: { startEquity, equityHistory, riskPct (in %), trades (horizon), paths, seed, minTrades }
 */
export function riskLab(plans, { startEquity = 0, equityHistory = null, riskPct = 1, trades = 100, paths = 1000, seed, minTrades = MIN_TRADES } = {}) {
  const closed = closedTrades(plans);
  const n = closed.length;
  const out = { n, minTrades, need: Math.max(0, minTrades - n), enough: n >= minTrades, riskPct: Number(riskPct) || 0 };
  if (!out.enough) return out;
  const tr = tradeReturns(closed, { startEquity, equityHistory, riskPct });
  Object.assign(out, { source: tr.source, fromEquity: tr.fromEquity, fromR: tr.fromR, skipped: tr.skipped, samples: tr.returns.length });
  if (tr.returns.length < minTrades) return { ...out, enough: false, reason: 'unsized', need: minTrades - tr.returns.length };
  const pnls = closed.map((p) => Number(p.realized_pnl) || 0);
  const allR = tr.rs.length === n;
  const vals = allR ? tr.rs : pnls;
  const wins = vals.filter((x) => x > 0);
  const losses = vals.filter((x) => x < 0).map((x) => -x);
  const decisive = wins.length + losses.length;
  const winRate = decisive ? wins.length / decisive : null;
  const avgWin = meanOf(wins);
  const avgLoss = meanOf(losses);
  const payoff = avgLoss ? (avgWin || 0) / avgLoss : wins.length ? Infinity : null;
  const k = kelly(winRate, payoff);
  const rWins = tr.rs.filter((x) => x > 0);
  const rLosses = tr.rs.filter((x) => x < 0);
  const q = sqn(tr.rs);
  return {
    ...out,
    mc: monteCarlo(tr.returns, { trades, paths, seed }),
    winRate, payoff, payoffUnit: allR ? 'R' : 'USD', kelly: k, advice: kellyAdvice(k, riskPct),
    sqn: q, sqnBand: sqnBand(q), rCount: tr.rs.length,
    avgWinR: meanOf(rWins), avgLossR: meanOf(rLosses), expectancyR: meanOf(tr.rs),
    streaks: streaks(pnls),
  };
}

/** One "what this means" sentence for the simulation. */
export function riskMeaning(lab) {
  const mc = lab && lab.mc;
  if (!mc) return null;
  const n = lab.n;
  const like = `If your next ${mc.trades} trades look like your last ${n}`;
  if (lab.kelly && !lab.kelly.edge && !lab.kelly.noLosses) return `${like}, the account is more likely to shrink than grow — the edge has to improve before position size matters.`;
  if (mc.riskOfRuin >= 0.05) return `At this size about ${oneIn(mc.riskOfRuin)} runs halve the account. Losses compound, so a smaller risk per trade cuts that sharply.`;
  if (mc.pBelowStart >= 0.35) return `The edge is thin: ${like}, you'd still be down in ${probText(mc.pBelowStart)} of runs. More trades will show whether it's real.`;
  if (mc.pDrawdown >= 0.3) return `${like}, most runs end higher — but ${probText(mc.pDrawdown)} of them dip 20% or more on the way. Decide now how you'd handle that.`;
  return `${like}, most runs end higher and 20% dips are rare. ${n < 30 ? `${n} trades is a small sample, so expect this picture to shift.` : 'The more trades behind it, the sturdier this gets.'}`;
}

// ------------------------------------------------------------------------------------------------ drawdown

/**
 * Underwater curve: how far each point of an equity series sits below its running peak, plus recovery stats.
 * points: [{ time, value }] — time as 'YYYY-MM-DD' / ISO string, unix seconds or ms. `now` (ms) is used for "days since
 * peak" and for drawdowns still open; it defaults to the last point.
 * → { series: [{ time, value }] (value = drawdown ≤ 0, a fraction), max: { dd, at, peakAt, recoveredAt, recovered,
 *     daysToTrough, recoveryDays, underwaterDays }, current: { dd, toRecover, peak, peakAt, daysSincePeak, underwater },
 *     longest: { days, from, to, ongoing }, episodes, points }
 */
export function drawdownSeries(points, { now } = {}) {
  const pts = [];
  for (const p of points || []) {
    const ms = p ? toMs(p.time) : null;
    const v = Number(p && p.value);
    if (ms != null && isNum(v)) pts.push({ time: p.time, ms, value: v });
  }
  pts.sort((a, b) => a.ms - b.ms);
  const blank = { dd: 0, at: null, peakAt: null, recoveredAt: null, recovered: true, daysToTrough: 0, recoveryDays: null, underwaterDays: 0 };
  if (!pts.length) return { series: [], max: blank, current: { dd: 0, toRecover: 0, peak: null, peakAt: null, daysSincePeak: 0, underwater: false }, longest: { days: 0, from: null, to: null, ongoing: false }, episodes: 0, points: 0 };
  const series = [];
  const eps = [];
  let peak = null;
  let peakPt = null;
  let open = null;
  for (const p of pts) {
    if (peak == null || p.value >= peak) {
      if (open) { open.recoveredAt = p.time; open.recoveredMs = p.ms; open = null; }
      peak = p.value;
      peakPt = p;
      series.push({ time: p.time, value: 0 });
      continue;
    }
    const dd = peak > 0 ? (peak - p.value) / peak : 0;
    if (!open) {
      open = { peakAt: peakPt.time, peakMs: peakPt.ms, peak, troughAt: p.time, troughMs: p.ms, dd: 0, recoveredAt: null, recoveredMs: null };
      eps.push(open);
    }
    if (dd > open.dd) { open.dd = dd; open.troughAt = p.time; open.troughMs = p.ms; }
    series.push({ time: p.time, value: dd ? -dd : 0 });
  }
  const last = pts[pts.length - 1];
  const nowMs = isNum(now) ? Math.max(now, last.ms) : last.ms;
  const days = (a, b) => Math.max(0, (b - a) / DAY_MS);
  let maxEp = null;
  for (const e of eps) if (!maxEp || e.dd > maxEp.dd) maxEp = e;
  const max = maxEp && maxEp.dd > 0 ? {
    dd: maxEp.dd, at: maxEp.troughAt, peakAt: maxEp.peakAt, recoveredAt: maxEp.recoveredAt, recovered: !!maxEp.recoveredAt,
    daysToTrough: days(maxEp.peakMs, maxEp.troughMs),
    recoveryDays: maxEp.recoveredAt ? days(maxEp.troughMs, maxEp.recoveredMs) : null,
    underwaterDays: days(maxEp.peakMs, maxEp.recoveredAt ? maxEp.recoveredMs : nowMs),
  } : blank;
  const curDd = open && peak > 0 ? (peak - last.value) / peak : 0;
  let longest = { days: 0, from: null, to: null, ongoing: false };
  for (const e of eps) {
    const d = days(e.peakMs, e.recoveredAt ? e.recoveredMs : nowMs);
    if (d > longest.days) longest = { days: d, from: e.peakAt, to: e.recoveredAt, ongoing: !e.recoveredAt };
  }
  return {
    series, max,
    current: { dd: curDd, toRecover: curDd > 0 && curDd < 1 ? 1 / (1 - curDd) - 1 : 0, peak, peakAt: peakPt.time, daysSincePeak: open ? days(peakPt.ms, nowMs) : 0, underwater: !!open },
    longest, episodes: eps.length, points: pts.length,
  };
}

/** Gain needed to win back a drawdown: 0.2 → 0.25 (a 20 % fall needs +25 %). */
export const gainToRecover = (dd) => (dd > 0 && dd < 1 ? 1 / (1 - dd) - 1 : dd >= 1 ? Infinity : 0);

/** One "what this means" sentence for the drawdown panel. */
export function drawdownMeaning(d) {
  if (!d || !d.points) return null;
  const m = d.max;
  if (!(m.dd > 0)) return 'No drawdown yet — every close has been at or above the previous peak.';
  const need = gainToRecover(m.dd);
  const tail = m.dd >= 0.15 ? ' The deeper the hole, the harder the climb — that’s why risk per trade matters.' : ' Losses hurt more than equal gains help, so small dips keep recovery quick.';
  return `Your worst dip (${MINUS}${pctText(m.dd)}) needed +${pctText(need)} to win back.${tail}`;
}
