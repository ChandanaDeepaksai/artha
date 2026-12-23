// Artha Trade — Quant lab: is a strategy still doing what its tests said it would?
//
// Every strategy is followed from the day it joined, on prices nobody had seen when it was tested. Because the rules are
// fixed, that record is simply a replay on the new candles: no bookkeeping that could be lost or edited. A strategy
// loses its vote when its results fall far outside what the tests make plausible. The bar is set against HALF of the
// tested profit, because real results are usually weaker than tests.
import { simulateBook } from './book.js';
import { DAY, dayIndex } from './panel.js';
import { warmDays } from './strategies.js';
import { drawdown, growth, YEAR } from './evidence.js';

export const HEALTH = Object.freeze({ minDays: 14, watch: -1.64, stop: -2.33, haircut: 0.5, drop: 1.5 });

const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);
const pct = (v) => `${(Math.abs(v) * 100).toFixed(1)}%`;

/**
 * Judge forward results against the tests.
 * x: daily returns since it joined; expect: { yearly, vol, drop } from the tests at the same risk.
 * → { state: 'new' | 'ok' | 'watch' | 'stop', why, z }
 */
export function health(x, expect) {
  const n = x.length;
  const dd = drawdown(x);
  if (!expect || !(expect.vol > 0)) return { state: 'new', why: 'No test results to compare with yet', z: null };
  if (expect.drop > 0 && dd.max > expect.drop * HEALTH.drop) return { state: 'stop', why: `Fell ${pct(dd.max)}, more than ${HEALTH.drop}× its worst fall in tests (${pct(expect.drop)})`, z: null };
  if (n < HEALTH.minDays) return { state: 'new', why: `Followed for ${n} ${n === 1 ? 'day' : 'days'}, too short to judge`, z: null };
  let sum = 0;
  for (const v of x) sum += v;
  const mean = (Math.max(0, expect.yearly) * HEALTH.haircut) / YEAR;
  const sd = expect.vol / Math.sqrt(YEAR);
  const z = (sum - n * mean) / (sd * Math.sqrt(n));
  if (z <= HEALTH.stop) return { state: 'stop', why: 'Results are far below what the tests predicted (about a 1 in 100 chance if it still worked)', z: r4(z) };
  if (z <= HEALTH.watch) return { state: 'watch', why: 'Weaker than the tests predicted. Still within what can happen by chance', z: r4(z) };
  return { state: 'ok', why: 'Results are in line with the tests', z: r4(z) };
}

/** A short copy of a growth curve (at most `max` points, always with the last one). */
export function thin(curve, max = 90) {
  const n = curve.length;
  if (n <= max) return Array.from(curve, r4);
  const out = [];
  for (let i = 0; i < max; i++) out.push(r4(curve[Math.round((i * (n - 1)) / (max - 1))]));
  return out;
}

/**
 * Replay a book (or one strategy) from `since` (unix s) to the lab's last finished bar. When the prices don't reach back
 * far enough (Delta serves about 22 months at a time), it starts on the first day every rule has its full look-back:
 * days on which a rule can't vote yet would look like days without profit.
 */
export function follow(lab, book, { since, riskPct = 1, maxPositions = 4, expect = null } = {}) {
  const from = Math.max(since, lab.panel.t0 + Math.max(0, ...book.map((b) => warmDays(b.spec))) * DAY);
  const a = dayIndex(lab, Math.floor(from / 86400) * 86400);
  const r = simulateBook(lab, book, { from, riskPct, maxPositions });
  const x = Float64Array.from(r.ret.subarray(a));
  const g = growth(x);
  const dd = drawdown(x);
  return {
    since: from, cut: from - since > DAY, days: Math.max(0, Math.floor((lab.end - from) / 86400)), result: r4(x.length ? g[g.length - 1] - 1 : 0), drop: r4(dd.max), dropNow: r4(dd.now),
    trades: r.trades.length, wins: r.trades.filter((t) => t.pnl > 0).length, open: r.open, curve: thin(g), ...health(x, expect),
  };
}
