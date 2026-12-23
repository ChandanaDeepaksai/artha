// Quant lab: the strategy maths, the honesty checks, the settings and the order logic (public/trade/js/core/quant/*).
import { eq, ok, near } from './assert.js';
import * as S from '../public/trade/js/core/quant/series.js';
import * as I from '../public/trade/js/core/indicators.js';
import { buildPanel, resample, createLab, dayIndex, STEP, HOUR, DAY } from '../public/trade/js/core/quant/panel.js';
import { FAMILIES, allSpecs, familySpec, votes, validSpec, specKey, specText, specTitle, rulesOf, ruleCount, warmDays } from '../public/trade/js/core/quant/strategies.js';
import { BOOK_RULES, COST, bookVotes, bookView, bookWeights, decide, fullSize, levelFor, simulateBook, stopFor } from '../public/trade/js/core/quant/book.js';
import * as E from '../public/trade/js/core/quant/evidence.js';
import { goodStretches, judge, research, runResearch, startOf, testBook } from '../public/trade/js/core/quant/research.js';
import { CORE, LIVE_NEEDS, LONG_RUN_DAYS, TRIAL_DAYS, bookOf, coreStrategies, lostVotes, newIdeas, normalizeQuant, quantRisk, roster } from '../public/trade/js/core/quant/settings.js';
import { follow, health, thin } from '../public/trade/js/core/quant/monitor.js';
import { VIEW_MAX_AGE, isOutside, mayOpen, planMoves, safeLeverage, whoAgrees } from '../public/trade/js/core/quant/trader.js';
import { TESTED } from '../public/trade/js/core/quant/library-data.js';
import { DEFAULT_RISK, mergeRisk } from '../public/trade/js/core/risk.js';
import { ASSETS, MARKETS } from '../public/trade/js/core/markets.js';
import { mulberry32 } from '../public/trade/js/core/risklab.js';

const T0 = Date.UTC(2024, 0, 1) / 1000;
const BAR = STEP * HOUR;
const throws = (fn, re, msg) => { let m = ''; try { fn(); } catch (e) { m = e.message; } ok(re.test(m), `${msg || 'throws'}: ${m || 'nothing was thrown'}`); };

/**
 * Made-up 4-hour candles for four coins that move together. `trend` > 0 adds spells of one to six weeks in which the
 * market drifts one way (what trend rules live on); 0 is a pure random walk.
 */
export function market({ days = 900, seed = 1, trend = 0, coins = ['BTC', 'ETH', 'SOL', 'XRP'], start = T0, vol = 0.012 } = {}) {
  const rnd = mulberry32(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const px = { BTC: 40000, ETH: 2000, SOL: 100, XRP: 0.6 };
  const out = Object.fromEntries(coins.map((a) => [a, []]));
  let left = 0;
  let dir = 0;
  for (let i = 0; i < days * 6; i++) {
    if (left <= 0) { left = Math.round((7 + rnd() * 35) * 6); dir = rnd() < 0.5 ? -1 : 1; }
    left -= 1;
    const common = gauss();
    for (const a of coins) {
      const k = a === 'BTC' ? 1 : 1.3;
      const o = px[a];
      // Minus half the variance: without it "random" prices would drift up by a quarter a year and reward every buyer.
      const c = o * Math.exp(k * (vol * (0.8 * common + 0.6 * gauss()) + trend * dir) - (k * vol) ** 2 / 2);
      const w = Math.abs(gauss()) * vol * 0.5 * k;
      const w2 = Math.abs(gauss()) * vol * 0.5 * k;
      out[a].push({ time: start + i * BAR, open: o, high: Math.max(o, c) * (1 + w), low: Math.min(o, c) * (1 - w2), close: c, volume: 1000 });
      px[a] = c;
    }
  }
  return out;
}
const cut = (candles, n) => Object.fromEntries(Object.entries(candles).map(([a, l]) => [a, l.slice(0, n)]));
const labOf = (candles, opts) => createLab(buildPanel(candles, opts));
const near2 = (a, b, eps, msg) => { ok((a !== a && b == null) || Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`); };
const CORE_BOOK = CORE.map((f) => ({ id: specKey(familySpec(f)), spec: familySpec(f), weight: 1 }));

const tests = [
  // ---------------------------------------------------------------- indicator maths
  { name: 'fast indicators agree with the chart indicators, bar for bar', fn() {
    const c = market({ days: 120, seed: 3 }).BTC;
    const close = Float64Array.from(c, (x) => x.close);
    const high = Float64Array.from(c, (x) => x.high);
    const low = Float64Array.from(c, (x) => x.low);
    const same = (a, b, name) => { for (let i = 0; i < c.length; i++) near2(a[i], b[i], Math.abs(b[i] || 1) * 1e-9, `${name}[${i}]`); };
    same(S.sma(close, 20), I.sma([...close], 20), 'sma');
    same(S.ema(close, 20), I.ema([...close], 20), 'ema');
    same(S.atr(high, low, close, 14), I.atr(c, 14), 'atr');
    same(S.rsi(close, 14), I.rsi([...close], 14), 'rsi');
    const d = I.donchian(c, 30);
    same(S.highest(high, 30), d.upper, 'highest');
    same(S.lowest(low, 30), d.lower, 'lowest');
    const b = I.bollinger([...close], 20, 2);
    const sd = S.stdev(close, 20);
    for (let i = 19; i < c.length; i++) near(b.mid[i] + 2 * sd[i], b.upper[i], 1e-6 * b.upper[i], `stdev[${i}]`);
  } },
  { name: 'a hole in the data restarts an indicator instead of poisoning it', fn() {
    const x = Float64Array.from({ length: 40 }, (_, i) => i + 1);
    x[20] = NaN;
    const m = S.sma(x, 5);
    eq(m[19], 18);
    ok(Number.isNaN(m[20]) && Number.isNaN(m[24]), 'warms up again');
    eq(m[25], 24);
    ok(Number.isNaN(S.highest(x, 5)[22]) && S.highest(x, 5)[26] === 27, 'highest restarts too');
    eq(S.rank(Float64Array.from([1, 2, 3, 2]), 4)[3], 0.75);
    near(S.efficiency(Float64Array.from([1, 2, 3, 4]), 3)[3], 1, 1e-12, 'a straight line is a perfect trend');
  } },
  { name: 'volatility: a constant move per bar gives exactly that move as yearly volatility', fn() {
    const c = Float64Array.from({ length: 400 }, (_, i) => 100 * Math.exp(0.01 * (i % 2)));
    near(S.volatility(c, 30, 2190)[399], 0.01 * Math.sqrt(2190), 1e-6);
  } },

  // ---------------------------------------------------------------- history on one clock
  { name: 'panel: unfinished candles are dropped, holes are filled flat, days line up on UTC midnight', fn() {
    const c = market({ days: 10, seed: 5 });
    const full = c.BTC.length;
    c.ETH.splice(7, 2); // two missing bars
    c.SOL = c.SOL.slice(20); // listed later
    const lastOpen = c.BTC[full - 1].time;
    const p = buildPanel(c, { now: lastOpen + BAR - 1 });
    eq(p.n, full - 1, 'the bar that is still forming is not used');
    eq(p.t0 % DAY, 0);
    eq(p.by.ETH.filled, 2);
    eq([p.by.ETH.o[7], p.by.ETH.h[8], p.by.ETH.c[8]], [c.ETH[6].close, c.ETH[6].close, c.ETH[6].close]);
    eq(p.by.SOL.first, 20);
    ok(Number.isNaN(p.by.SOL.c[19]), 'nothing is invented before a listing');
    const d = resample(p, 24);
    eq(d.n, Math.floor(p.n / 6), 'only complete days');
    eq(d.by.BTC.o[1], p.by.BTC.o[6]);
    eq(d.by.BTC.c[1], p.by.BTC.c[11]);
    eq(d.by.BTC.h[1], Math.max(...p.by.BTC.h.slice(6, 12)));
    ok(Number.isNaN(d.by.SOL.c[3]) && d.by.SOL.first === 4, 'a day the coin was only partly listed does not count');
    eq(buildPanel({ BTC: [] }).assets, []);
    eq(buildPanel({ BTC: [{ time: 5, open: 1, high: 1, low: 1, close: 1 }, { time: 0, open: 0, high: 1, low: 1, close: 1 }] }).n, 0, 'off-grid and broken candles are ignored');
  } },
  { name: 'panel: funding is charged to whoever holds the position when it is paid', fn() {
    const c = market({ days: 3, seed: 6 });
    const p = buildPanel(c, { funding: { BTC: [{ time: T0 + 8 * HOUR, rate: 0.0003 }], ETH: 0.0001 } });
    eq([p.by.BTC.f[0], p.by.BTC.f[1], p.by.BTC.f[2]], [0, 0.0003, 0], 'paid at 08:00 belongs to the 04:00–08:00 bar');
    eq(Array.from(p.by.ETH.f.slice(0, 6)), [0, 0.0001, 0, 0.0001, 0, 0.0001], 'a flat rate is paid three times a day');
    near(resample(p, 24).by.ETH.f[0], 0.0003, 1e-12);
  } },

  // ---------------------------------------------------------------- strategies
  { name: 'no strategy can see the future: every vote is the same with and without later prices', fn() {
    const c = market({ days: 420, seed: 11, trend: 0.0012 });
    const funding = Object.fromEntries(Object.keys(c).map((a) => [a, c[a].filter((_, i) => i % 2 === 1).map((x, i) => ({ time: x.time + BAR, rate: 0.0001 + 0.0004 * Math.sin(i / 40) }))]));
    const full = labOf(c, { funding });
    const specs = [...allSpecs(), ...FAMILIES.map((f) => familySpec(f.id))];
    for (const n of [1501, 1999, 2394]) {
      const part = labOf(cut(c, n), { funding });
      let differ = 0;
      let active = 0;
      for (const spec of specs) for (const a of full.assets) {
        const x = votes(part, spec, a)[n - 1];
        if (x !== 0) active += 1;
        if (Math.abs(x - votes(full, spec, a)[n - 1]) > 1e-6) differ += 1;
      }
      eq(differ, 0, `votes after bar ${n} do not change when more prices arrive`);
      ok(active > 200, `the comparison means something (${active} votes were not zero)`);
      eq(bookView(part, CORE_BOOK).coins.BTC.vote.toFixed(6), bookVotes(full, CORE_BOOK).BTC[n - 1].toFixed(6), 'the live view equals the history test');
    }
  } },
  { name: 'every strategy is described, has a stable key and survives a trip through the database', fn() {
    const specs = [...allSpecs(), ...FAMILIES.map((f) => familySpec(f.id))];
    eq(new Set(allSpecs().map(specKey)).size, allSpecs().length, 'keys are unique');
    for (const s of specs) {
      ok(validSpec(JSON.parse(JSON.stringify(s))), specKey(s));
      ok(specTitle(s).length > 5 && specText(s).length > 80 && !/undefined|NaN|null/.test(specTitle(s) + specText(s)), specText(s));
      ok(ruleCount(s) >= 4, 'always several versions voting');
    }
    eq(allSpecs().length, 436);
    eq(rulesOf(familySpec('trend')).length, 28);
    for (const bad of [null, 'x', {}, { f: 'nope', band: 'all', side: 'both', mkt: 0 }, { f: 'trend', band: 'warp', side: 'both', mkt: 0 }, { f: 'trend', band: 'all', side: 'both', mkt: 73 }, { f: 'trend', band: 'all', side: 'both', mkt: '100' }, { f: 'spread', band: 'all', side: 'long', mkt: 0 }]) ok(!validSpec(bad), JSON.stringify(bad));
  } },
  { name: 'direction and market check do what they say', fn() {
    const lab = labOf(market({ days: 500, seed: 21, trend: 0.0015 }));
    const v = (side, mkt) => votes(lab, { f: 'trend', band: 'all', side, mkt }, 'ETH');
    const both = v('both', 0);
    const long = v('long', 0);
    const short = v('short', 0);
    ok(both.some((x) => x > 0) && both.some((x) => x < 0));
    ok(long.every((x) => x >= 0) && short.every((x) => x <= 0));
    for (let i = 0; i < both.length; i++) near(long[i] + short[i], both[i], 1e-6, 'long and short parts add up');
    const btc = lab.panel.by.BTC.c;
    const avg = S.sma(btc, 300);
    const gated = v('both', 50);
    for (let i = 0; i < gated.length; i++) if (gated[i] !== 0) ok(gated[i] > 0 ? btc[i] >= avg[i] : btc[i] < avg[i], `bar ${i}: longs only above Bitcoin's 50-day average, shorts only below`);
    const mix = v('mix', 'mix');
    const parts = ['both', 'long'].flatMap((s) => [50, 100, 200].map((m) => v(s, m)));
    for (let i = 0; i < mix.length; i += 7) near(mix[i], parts.reduce((s, p) => s + p[i], 0) / 6, 1e-6, 'the mixed version is the average of its parts');
  } },
  { name: 'strong against weak holds one long and one short at a time', fn() {
    const lab = labOf(market({ days: 300, seed: 8 }));
    for (const spec of [{ f: 'spread', band: 'fast', side: 'both', mkt: 0 }]) {
      const v = lab.assets.map((a) => votes(lab, spec, a));
      for (let i = 60 * 6; i < v[0].length; i += 5) near(v.reduce((s, x) => s + x[i], 0), 0, 1e-6, 'longs and shorts cancel out');
    }
  } },

  // ---------------------------------------------------------------- votes → positions
  { name: 'decide: when to open, hold, trim, grow, close, flip and wait', fn() {
    const d = (vote, side, size, extra = {}) => { const r = decide({ vote, side, size, ...extra }); return `${r.do}/${r.why}`; };
    eq(d(0.19, 0, 0), 'wait/vote');
    eq(d(0.2, 0, 0), 'open/vote');
    eq(decide({ vote: -0.3, side: 0, size: 0 }).side, -1);
    near(decide({ vote: -0.3, side: 0, size: 0 }).level, 0.5, 1e-12, 'half a position for a half-hearted vote');
    eq(decide({ vote: 0.9, side: 0, size: 0 }).level, 1, 'never more than a full position');
    eq(d(0.12, 1, 0.4), 'hold/vote', 'a weaker vote keeps a trade that is already open');
    eq(d(0.09, 1, 0.4), 'close/vote');
    eq(d(-0.15, 1, 0.4), 'close/vote', 'turned, but too weak to reverse');
    eq(d(-0.25, 1, 0.4), 'close/flip');
    eq(d(0.6, 1, 0.6), 'grow/size');
    eq(d(0.5, 1, 0.6), 'hold/vote', 'small differences are not worth the fees');
    eq(d(0.12, 1, 0.9), 'trim/size');
    eq(d(0.5, 0, 0, { stoppedSide: 1, sinceStop: 5 }), 'wait/cool');
    eq(d(0.5, 0, 0, { stoppedSide: 1, sinceStop: 24 }), 'open/vote');
    eq(d(-0.5, 0, 0, { stoppedSide: 1, sinceStop: 5 }), 'open/vote', 'the other side is free');
    eq(d(NaN, 0, 0), 'wait/vote');
  } },
  { name: 'weights add up, and a strategy without a vote does not count', fn() {
    const w = bookWeights([{ id: 'a', spec: familySpec('trend'), weight: 1 }, { id: 'b', spec: familySpec('burst'), weight: 3 }, { id: 'c', spec: familySpec('fade'), weight: 0 }, { id: 'd', spec: { f: 'hack' }, weight: 5 }]);
    eq(w.map((x) => [x.id, x.weight]), [['a', 0.25], ['b', 0.75]]);
    const lab = labOf(market({ days: 400, seed: 2, trend: 0.001 }));
    const v = bookView(lab, [...CORE_BOOK, { id: 'watched', spec: familySpec('spread'), weight: 0 }]).coins.BTC;
    eq(v.votes.length, 7, 'a watched strategy is shown');
    eq(v.votes[6].weight, 0);
    near(v.vote, v.votes.reduce((s, x) => s + x.weight * x.vote, 0), 1e-9);
  } },
  { name: 'history test: money adds up to the cent, costs, funding and stops included', fn() {
    // One coin, price flat at 100 with a 2 % daily range, then a crash. The vote is given, so everything can be checked by hand.
    const n = 6 * 60;
    const bars = Array.from({ length: n }, (_, i) => ({ time: T0 + i * BAR, open: 100, high: 101, low: 99, close: 100, volume: 1 }));
    for (let i = n - 10; i < n; i++) Object.assign(bars[i], { open: 80, high: 81, low: 79, close: 80 });
    const lab = labOf({ BTC: bars }, { funding: { BTC: 0.0001 } });
    const vote = new Float64Array(n);
    const from = 6 * 30;
    for (let i = from - 1; i < n; i++) vote[i] = 0.6;
    const once = vote.map((v, i) => (i >= n - 10 ? 0 : v)); // no second trade after the crash
    const r = simulateBook(lab, [], { votes: { BTC: once }, from: T0 + from * BAR });
    const range = 2;
    const w = 0.01 / ((3 * range) / 100 + 2 * COST);
    near(fullSize({ riskPct: 1, maxNotional: 1, cost: COST }, 100, range), w, 1e-12);
    eq(r.trades.length, 1);
    const t = r.trades[0];
    eq([t.side, t.entry, t.why, t.in], [1, 100, 'stop', T0 + from * BAR]);
    eq(t.exit, 80, 'a crash through the stop fills at the worse opening price, not at the stop');
    const payments = Math.floor((n - 10) / 2) - from / 2; // two bars per payment; the last one falls due at the crash price
    const qty = w / 100;
    const expected = -w * COST + qty * (80 - 100) - ((payments - 1) * 100 + 80) * qty * 0.0001 - qty * 80 * COST;
    near(t.pnl, expected, 1e-9, 'fee in + price change + funding + fee out');
    let v = 1;
    for (const x of r.ret) v *= 1 + x;
    near(v, 1 + expected, 1e-9, 'daily results compound to the same number');
    eq(r.stops, 1);
    // A normal stop: the bar dips through it but opens above.
    for (let i = n - 10; i < n; i++) Object.assign(bars[i], { open: 100, high: 101, low: i === n - 10 ? 90 : 99, close: 100 });
    const r2 = simulateBook(labOf({ BTC: bars }), [], { votes: { BTC: vote }, from: T0 + from * BAR });
    eq(r2.trades[0].exit, stopFor(1, 100, range));
    ok(r2.trades[0].r < -0.99 && r2.trades[0].r > -1.01, `a stop costs one unit of risk, fees included (${r2.trades[0].r})`);
    eq(Object.keys(r2.open), ['BTC'], 'taken again a day after the stop');
    eq((r2.open.BTC.since - r2.trades[0].out) / HOUR, BOOK_RULES.cool);
  } },
  { name: 'history test: at most N positions, no adding, trims and flips at the next open', fn() {
    const c = market({ days: 200, seed: 31 });
    const lab = labOf(c);
    const n = lab.panel.n;
    const flat = (v) => new Float64Array(n).fill(v);
    const r = simulateBook(lab, [], { votes: { BTC: flat(0.6), ETH: flat(0.4), SOL: flat(-0.5), XRP: flat(0.3) }, from: T0 + 40 * DAY, maxPositions: 2, rules: { stopAtr: 1e3 }, riskPct: 100 });
    eq(Object.keys(r.open).sort(), ['BTC', 'SOL'], 'the two strongest votes get the places');
    // A coin with an even daily range, so that only the vote changes the size.
    const even = labOf({ BTC: Array.from({ length: n }, (_, i) => ({ time: T0 + i * BAR, open: 100 + (i % 6) / 10, high: 102, low: 98, close: 100 + ((i + 1) % 6) / 10, volume: 1 })) });
    const v = flat(0.6);
    for (let i = 600; i < 700; i++) v[i] = 0.12; // weak but alive: trimmed to a fifth
    for (let i = 700; i < n; i++) v[i] = -0.6; // turned: reversed
    const q = simulateBook(even, [], { votes: { BTC: v }, from: T0 + 40 * DAY });
    const w = 0.01 / ((3 * 4) / 100 + 2 * COST);
    eq(q.trades.length, 1);
    eq([q.trades[0].why, q.trades[0].out, q.trades[0].exit], ['flip', T0 + 701 * BAR, 100.5], 'decided on the close of bar 700, filled at the open of 701');
    eq([q.open.BTC.side, q.open.BTC.entry], [-1, 100.5]);
    near(q.turnover, w * (1 + 0.8 + 0.2 + 1), 0.002, 'every change of size is paid for');
  } },
  { name: 'history test: a daily loss limit closes everything until the next day', fn() {
    const lab = labOf(market({ days: 300, seed: 14, vol: 0.03 }));
    const n = lab.panel.n;
    const votesUp = Object.fromEntries(lab.assets.map((a) => [a, new Float64Array(n).fill(0.6)]));
    const o = { votes: votesUp, from: T0 + 40 * DAY, riskPct: 5, rules: { cool: 0 } };
    const free = simulateBook(lab, [], o);
    const held = simulateBook(lab, [], { ...o, dailyLossPct: 3 });
    ok(held.trades.some((t) => t.why === 'halt'), 'the limit was hit');
    ok(Math.min(...held.ret) >= Math.min(...free.ret) - 1e-9, 'the worst day is no worse with the limit');
  } },

  // ---------------------------------------------------------------- luck or edge
  { name: 'statistics match known values', fn() {
    near(E.normCdf(1.959964), 0.975, 1e-6);
    near(E.normCdf(-1), 0.158655, 1e-6);
    near(E.normInv(0.975), 1.959964, 1e-6);
    near(E.normInv(E.normCdf(0.37)), 0.37, 1e-6);
    near(E.luckySharpe(1000, 1), 3.2551, 0.01, 'the best of 1,000 worthless ideas looks like this');
    eq(E.luckySharpe(1, 1), 0);
    const x = Float64Array.from({ length: 730 }, (_, i) => (i % 2 ? 0.01 : -0.008));
    const { mean, sd } = E.moments(x);
    near(E.sharpe(x), (mean / sd) * Math.sqrt(365), 1e-12);
    ok(E.probabilisticSharpe(x) > 0.99 && E.probabilisticSharpe(x, 50) < 0.01);
    ok(E.deflatedSharpe(x, 1000, 1) < E.probabilisticSharpe(x), 'having tried many ideas lowers the odds');
    near(E.drawdown([0.1, -0.5, 0.2]).max, 0.5, 1e-12);
    eq(E.drawdown([0.1, -0.5, 0.2]).longest, 2);
    near(E.summary([0.1, -0.5, 0.2]).total, 1.1 * 0.5 * 1.2 - 1, 1e-12);
    near(E.correlation([1, 2, 3], [2, 4, 6]), 1, 1e-12);
    eq(E.buckets([0.1, 0.1, 0.1], 30).map((b) => [b.key, Math.round(b.ret * 1e4)]), [['1970-01', 1000], ['1970-02', 2100]]);
    const b = E.bootstrap(x, { runs: 300, seed: 4 });
    ok(b.sharpe[0] <= b.sharpe[1] && b.sharpe[1] <= b.sharpe[2] && b.loss >= 0 && b.loss <= 1);
    eq(E.bootstrap(x, { runs: 50, seed: 4 }), E.bootstrap(x, { runs: 50, seed: 4 }), 'same seed, same answer');
  } },
  { name: 'overfitting check: picking the best of many coin flips is exposed, a real edge is not', fn() {
    const rnd = mulberry32(9);
    const noise = Array.from({ length: 60 }, () => Float64Array.from({ length: 1000 }, () => rnd() - 0.5));
    const bad = E.overfitProbability(noise, 10);
    eq(bad.splits, 252);
    ok(bad.pbo > 0.3, `the winner of one half is ordinary on the other half (${bad.pbo})`);
    const real = [...noise, Float64Array.from({ length: 1000 }, () => rnd() - 0.4)];
    ok(E.overfitProbability(real, 10).pbo < 0.05, 'a genuine edge wins on both halves');
    eq(E.overfitProbability([noise[0]]).pbo, null);
  } },
  { name: 'research run: random prices produce no strategies', fn() {
    // Over 36 such worlds 2 of 324 ideas passed (scripts/quant-research.mjs --noise). Three shorter ones are enough to
    // notice a regression.
    let passed = 0;
    for (const seed of [101, 202, 303]) {
      const r = runResearch(labOf(market({ days: 1200, seed })), { funding: false });
      passed += r.passed.length;
      eq(r.book === null, r.passed.length === 0);
    }
    ok(passed <= 1, `${passed} of 27 ideas passed on pure noise`);
  } },
  { name: 'research run: finds the trend when there is one, rejects the ideas that bet against it, and repeats exactly', fn() {
    const c = market({ days: 1100, seed: 77, trend: 0.0022 });
    let last = 0;
    const g = research(labOf(c), { funding: false });
    let step = g.next();
    while (!step.done) { ok(step.value.done >= last && step.value.done <= step.value.total && step.value.text, 'progress moves forward'); last = step.value.done; step = g.next(); }
    const r = step.value;
    ok(['trend', 'breakout', 'average'].every((f) => r.passed.includes(f)), `passed: ${r.passed}`);
    ok(!r.passed.includes('fade'), 'betting on a return to the average loses here');
    eq(r.tested, 388, 'funding ideas are left out without funding history');
    ok(r.families.every((f) => f.checks.length === 4 && f.checks.every((k) => k.text)), 'every verdict is explained');
    ok(r.book.yearly > 0 && r.book.drop > 0);
    ok(JSON.stringify(r).length < 9000, 'small enough to store');
    eq(JSON.stringify(runResearch(labOf(c), { funding: false })), JSON.stringify(r));
    throws(() => runResearch(labOf(market({ days: 300, seed: 1 }))), /Not enough price history/);
  } },
  { name: 'the four questions: one “no” is enough to fail', fn() {
    const good = Float64Array.from({ length: 1000 }, (_, i) => (i % 2 ? 0.01 : -0.007));
    const ask = (o) => { const v = judge({ x: good, x2: good, share: 0.9, variants: 48, ...o }); return `${v.pass}:${v.checks.filter((c) => !c.ok).map((c) => c.id).join()}`; };
    eq(ask({}), 'true:');
    eq(ask({ x2: good.map((v) => v - 0.002) }), 'false:costs');
    eq(ask({ share: 0.5 }), 'false:broad');
    const oneRun = Float64Array.from({ length: 1000 }, (_, i) => (i < 180 ? (i % 2 ? 0.03 : -0.005) : i % 2 ? 0.004 : -0.0042));
    eq(ask({ x: oneRun }), 'false:steady', 'one lucky spell is not enough');
    eq(goodStretches(good).of, 5);
    ok(/chance/.test(judge({ x: good.map((v) => v - 0.0014), x2: good, share: 1, variants: 4 }).checks[2].text));
  } },
  { name: 'testing one strategy reports everything the page shows', fn() {
    const lab = labOf(market({ days: 700, seed: 40, trend: 0.0015 }));
    const r = testBook(lab, familySpec('trend'));
    ok(r.ok && r.trades > 5 && r.stretches.of >= 2 && r.x.length === r.days);
    ok(r.twice < r.total, 'double costs leave less');
    eq(testBook(labOf(market({ days: 230, seed: 1 })), familySpec('trend')).ok, false);
    const start = startOf(lab);
    ok(start % DAY === 0 && start >= T0 + warmDays(familySpec('trend')) * DAY);
  } },

  // ---------------------------------------------------------------- settings
  { name: 'settings from the browser are cleaned before anything uses them', fn() {
    const d = normalizeQuant(undefined);
    eq([d.on, d.live, d.risk_pct, d.max_drop_pct, d.strategies.length], [false, false, 1, 15, 6]);
    eq(d.strategies.map((s) => s.spec.f), [...CORE]);
    const q = normalizeQuant({ on: 'yes', live: 1, risk_pct: 99, max_drop_pct: -4, coins: ['BTC', 'DOGE', 'BTC'], strategies: [
      { spec: { f: 'trend', band: 'fast', side: 'long', mkt: 100, evil: '<img>' }, on: true, from: 'hacker', since: 'x', vote: 'yes' },
      { spec: { f: 'trend', band: 'fast', side: 'long', mkt: 100 }, on: true },
      { spec: { f: 'rm -rf' } }, null, 7,
    ] });
    eq([q.on, q.live, q.risk_pct, q.max_drop_pct, q.coins], [false, false, 5, 3, ['BTC']], 'only a real true switches anything on');
    eq(q.strategies, [{ key: 'trend-fast-long-100', spec: { f: 'trend', band: 'fast', side: 'long', mkt: 100 }, on: true, from: 'you', since: null }]);
    eq(normalizeQuant({ strategies: [] }).strategies, [], 'an emptied list stays empty');
    eq(normalizeQuant({ strategies: allSpecs().map((spec) => ({ spec })) }).strategies.length, 20);
    eq(normalizeQuant(q), q, 'cleaning twice changes nothing');
    for (const bad of [[], 'x', 5, null]) eq(normalizeQuant(bad), d);
    eq(quantRisk({ risk_pct: 2 }, { risk_pct: 1 }), 1, 'never above the account’s own risk per trade');
    eq(quantRisk({ risk_pct: 0.5 }, { risk_pct: 1 }), 0.5);
  } },
  { name: 'who votes: tested ideas now, new ideas after their trial, broken ones not', fn() {
    const now = T0;
    const q = normalizeQuant({ on: true, strategies: [...coreStrategies().slice(0, 2), { spec: familySpec('spread'), from: 'search', since: now - 10 * DAY }, { spec: familySpec('crowd'), from: 'search', since: now - (TRIAL_DAYS + 1) * DAY }, { spec: { f: 'dip', band: 'fast', side: 'long', mkt: 0 }, from: 'you', since: now, vote: true }, { spec: familySpec('burst'), from: 'core', on: false }] });
    const list = roster(q, { now, verdicts: { [q.strategies[1].key]: { state: 'stop' } } });
    eq(list.map((s) => s.state), ['voting', 'paused', 'trial', 'voting', 'voting', 'off']);
    eq(bookOf(list).map((b) => b.id), [q.strategies[0].key, q.strategies[3].key, q.strategies[4].key]);
    eq(roster({ ...q, auto_pause: false }, { now, verdicts: { [q.strategies[1].key]: { state: 'stop' } } })[1].state, 'voting');
    eq(newIdeas(q, { passed: ['trend', 'fade', 'nonsense'] }).map((x) => x.key), [specKey(familySpec('fade'))]);
    eq(newIdeas(q, null), []);
  } },
  { name: 'a research run takes a vote away only when it has the history to judge, or the idea loses money', fn() {
    const q = normalizeQuant({});
    const report = (days, bad) => ({ days, families: CORE.map((f) => ({ f, pass: f !== 'breakout', checks: ['costs', 'steady', 'chance', 'broad'].map((id) => ({ id, ok: f !== 'breakout' || !bad.includes(id), text: `${id} text` })) })) });
    eq(lostVotes(q, report(800, ['chance'])), {}, 'two years can’t prove luck');
    ok(/chance text/.test(lostVotes(q, report(LONG_RUN_DAYS, ['chance'])).breakout));
    ok(/costs text/.test(lostVotes(q, report(800, ['costs', 'chance'])).breakout), 'losing money counts at once');
    eq(lostVotes(q, null), {});
  } },
  { name: 'health check: fine, weak, broken, and too early to tell', fn() {
    const expect = { yearly: 0.12, vol: 0.08, drop: 0.08 };
    const sd = 0.08 / Math.sqrt(365);
    const run = (n, shift) => Float64Array.from({ length: n }, (_, i) => (i % 2 ? sd : -sd) + shift);
    eq(health(run(5, 0), expect).state, 'new');
    eq(health(run(100, 0.0003), expect).state, 'ok');
    eq(health(run(100, -0.18 * sd), expect).state, 'watch');
    eq(health(run(100, -0.24 * sd), expect).state, 'stop');
    const crash = health(Float64Array.from([-0.05, -0.05, -0.05]), expect);
    eq(crash.state, 'stop', 'a fall far beyond the tests stops it at once');
    ok(/worst fall/.test(crash.why));
    eq(health(run(50, 0), null).state, 'new');
    eq(thin(Float64Array.from({ length: 500 }, (_, i) => i), 5), [0, 125, 250, 374, 499]);
  } },
  { name: 'a strategy that has run for years is judged on the days it could vote', fn() {
    const spec = familySpec('trend');
    const c = market({ days: 665, seed: 21, trend: 0.004 });
    const lab = labOf(c, { funding: { BTC: 0.0001, ETH: 0.0001, SOL: 0.0001, XRP: 0.0001 } });
    const f = follow(lab, [{ id: 'x', spec, weight: 1 }], { since: T0 - 900 * DAY });
    eq(f.since, T0 + warmDays(spec) * DAY, 'starts when the look-back is complete, not when the prices begin');
    eq([f.days, f.cut], [665 - warmDays(spec), true], 'and the page can say that this is not the whole time');
    const same = follow(lab, [{ id: 'x', spec, weight: 1 }], { since: f.since });
    eq([f.result, f.trades, same.cut], [same.result, same.trades, false]);
    const early = follow(labOf(market({ days: 40, seed: 21 })), [{ id: 'x', spec, weight: 1 }], { since: T0 });
    eq([early.days, early.result, early.trades, early.state], [0, 0, 0, 'new'], 'too little history: nothing is claimed');
  } },
  { name: 'following a strategy replays it on new prices only', fn() {
    const lab = labOf(market({ days: 500, seed: 60, trend: 0.0015 }));
    const since = T0 + 400 * DAY + 5000;
    const f = follow(lab, CORE_BOOK, { since, expect: { yearly: 0.1, vol: 0.08, drop: 0.5 } });
    eq(f.days, 99);
    ok(f.curve.length <= 90 && f.trades >= 1 && ['ok', 'watch', 'new', 'stop'].includes(f.state));
    const r = simulateBook(lab, CORE_BOOK, { from: since });
    eq(f.trades, r.trades.length);
    ok(r.trades.every((t) => t.in >= since), 'nothing from before it joined');
    near(f.result, E.growth(r.ret.subarray(dayIndex(lab, T0 + 400 * DAY))).at(-1) - 1, 1e-4);
  } },

  // ---------------------------------------------------------------- orders
  ...(() => {
    const NOW = T0 + 3600;
    const px = { BTC: 50000, ETH: 2500, SOL: 100, XRP: 1 };
    const votesOf = (v) => [{ id: 'trend-all-mix-mix', vote: v, weight: 0.5, ready: true }, { id: 'burst-all-mix-mix', vote: v, weight: 0.5, ready: true }];
    const view = (v, extra = {}) => ({ at: T0, coins: Object.fromEntries(Object.entries({ BTC: 0, ETH: 0, SOL: 0, XRP: 0, ...v }).map(([a, x]) => [a, { vote: x, votes: votesOf(x), range: px[a] * 0.03, close: px[a], ready: true, ...extra }])) });
    const settings = (o = {}) => ({ mode: 'paper', bot_enabled: true, auto_execute: true, kill_switch: false, risk: { ...DEFAULT_RISK, max_positions: 4 }, ...o });
    const on = normalizeQuant({ on: true });
    const go = (o) => planMoves({ quant: on, settings: settings(), prices: px, equity: 10000, nowMs: NOW * 1000, ...o });
    const held = (asset, side, contracts, o = {}) => ({ id: `p-${asset}`, asset, side, status: 'open', source: 'strategy', mode: 'paper', size_contracts: contracts, remaining: contracts, entry_fill: px[asset], ...o });
    const full = (asset, risk = 1) => Math.floor((10000 * risk / 100) / ((px[asset] * 0.09 + (px[asset] * 2 + px[asset] * 0.09) * 0.0005 * 1.18 + px[asset] * 1.09 * 0.0005) * MARKETS[asset].contractValue));
    return [
      { name: 'orders: a strong vote opens a risk-sized trade with a stop on the right side', fn() {
        const r = go({ view: view({ BTC: 0.6, SOL: -0.3 }) });
        eq(r.moves.map((m) => [m.asset, m.do, m.plan.side]), [['BTC', 'open', 'long'], ['SOL', 'open', 'short']], 'strongest vote first');
        const p = r.moves[0].plan;
        eq([p.source, p.entry_type, p.stop_loss, p.take_profits.length, p.mode, p.author], ['strategy', 'market', 45500, 0, 'paper', null]);
        ok(p.risk_usd <= 100 && p.risk_usd > 90, `full vote risks 1% of $10,000 (${p.risk_usd})`);
        const s = r.moves[1].plan;
        eq(s.stop_loss, 109);
        ok(s.risk_usd <= 50 && s.risk_usd > 35, `half a vote risks half (${s.risk_usd})`);
        ok(/trend vote and momentum burst agree/.test(p.notes), p.notes);
        eq(p.orders.quant.bar, T0);
        eq(r.coins.ETH.state, 'wait');
      } },
      { name: 'orders: hold, trim, grow, close and flip for a trade that is open', fn() {
        const f = full('BTC');
        const m = (vote, contracts, side = 'long') => go({ view: view({ BTC: vote }), plans: [held('BTC', side, contracts)] });
        eq(m(0.6, f).moves, []);
        eq(m(0.6, f).coins.BTC.state, 'hold');
        const trim = m(0.15, f).moves[0];
        eq([trim.do, trim.planId, trim.reason], ['trim', 'p-BTC', 'strategy_trim']);
        ok(trim.percent > 65 && trim.percent <= 76, `down to a quarter (${trim.percent}%)`);
        const grow = m(0.6, Math.round(f * 0.4)).moves;
        eq(grow.map((x) => [x.do, x.reason, x.again]), [['close', 'strategy_resize', true]], 'closes first, the bigger trade follows');
        eq(m(0.05, f).moves.map((x) => [x.do, x.reason, x.again]), [['close', 'strategy_exit', false]]);
        eq(m(-0.4, f).moves.map((x) => [x.do, x.reason, x.again]), [['close', 'strategy_flip', true]]);
        eq(m(0.3, 5, 'short').moves[0].reason, 'strategy_flip');
      } },
      { name: 'orders: switched off, it still closes what it opened but opens nothing', fn() {
        const off = normalizeQuant({ on: false });
        const r = go({ quant: off, view: view({ BTC: 0, ETH: 0.7, SOL: 0.7 }), plans: [held('BTC', 'long', 5), held('SOL', 'long', 2)] });
        eq(r.moves.map((m) => [m.asset, m.do, m.reason]), [['BTC', 'close', 'strategy_exit']]);
        eq([r.coins.ETH.state, r.coins.SOL.state], ['blocked', 'hold'], 'and it does not grow a trade either');
        ok(/switched off/.test(r.coins.ETH.text));
        const killed = go({ settings: settings({ kill_switch: true }), view: view({ ETH: 0.7 }) });
        eq(killed.moves, []);
        ok(/kill switch/i.test(killed.coins.ETH.text));
        eq(go({ settings: settings({ bot_enabled: false }), view: view({ ETH: 0.7 }) }).moves, []);
      } },
      { name: 'orders: real money needs your approval, a finished paper trial and the global permission', fn() {
        const live = settings({ mode: 'live' });
        const v = view({ BTC: 0.7 });
        const yes = normalizeQuant({ on: true, live: true });
        eq(go({ settings: live, view: v, liveReady: true }).moves, [], 'not approved');
        eq(go({ settings: live, quant: yes, view: v, liveReady: false }).moves, [], 'trial not finished');
        ok(/paper trial/.test(go({ settings: live, quant: yes, view: v }).coins.BTC.text));
        eq(go({ settings: { ...live, auto_execute: false }, quant: yes, view: v, liveReady: true }).moves, [], 'global permission off');
        eq(go({ settings: live, quant: yes, view: v, liveReady: true }).moves.map((m) => m.plan.mode), ['live']);
        eq(mayOpen(settings({ auto_execute: false }), on).ok, true, 'paper only needs the strategies’ own switch');
      } },
      { name: 'orders: stays out of a coin you trade yourself, respects limits, late data and small accounts', fn() {
        const own = { ...held('BTC', 'long', 3), source: 'manual' };
        const a = go({ view: view({ BTC: 0.7 }), plans: [own] });
        eq(a.moves, []);
        ok(/You already have a BTC trade/.test(a.coins.BTC.text));
        eq(go({ view: view({ BTC: 0.7 }), plans: [{ ...own, mode: 'live' }] }).moves.length, 1, 'a trade in the other mode is another account');
        const lim = go({ settings: settings({ risk: { ...DEFAULT_RISK, max_positions: 2 } }), view: view({ BTC: 0.3, ETH: 0.7, SOL: 0.5 }) });
        eq(lim.moves.map((m) => m.asset), ['ETH', 'SOL']);
        ok(/limit of 2 open trades/.test(lim.coins.BTC.text), lim.coins.BTC.text);
        const freed = go({ settings: settings({ risk: { ...DEFAULT_RISK, max_positions: 1 } }), view: view({ BTC: 0, ETH: 0.7 }), plans: [held('BTC', 'long', 5)] });
        eq(freed.moves.map((m) => [m.asset, m.do]), [['BTC', 'close'], ['ETH', 'open']], 'a closing trade frees its place');
        eq(go({ view: view({ BTC: 0.7 }), nowMs: (T0 + VIEW_MAX_AGE + 60) * 1000 }).coins.BTC.state, 'blocked', 'old votes are not traded on');
        const small = go({ view: view({ BTC: 0.3 }), equity: 300 });
        eq(small.moves, []);
        ok(/too big for this account.*needs about \$/.test(small.coins.BTC.text), small.coins.BTC.text);
        eq(go({ quant: normalizeQuant({ on: true, coins: ['ETH'] }), view: view({ BTC: 0.7 }) }).moves, []);
        eq(go({ settings: settings({ risk: { ...DEFAULT_RISK, allowed_assets: ['ETH'] } }), view: view({ BTC: 0.7 }) }).moves, []);
        eq(go({ view: view({ BTC: 0.7 }, { ready: false }) }).moves, [], 'needs its full history first');
        eq(go({ view: view({ BTC: 0.7 }), prices: {} }).coins.BTC.state, 'late');
        eq(go({ view: null }).moves, []);
      } },
      { name: 'orders: one at a time per coin, and a pause after a stop or a manual close', fn() {
        eq(go({ view: view({ BTC: -0.7 }), plans: [held('BTC', 'long', 5, { status: 'placed' })] }).coins.BTC.state, 'busy');
        eq(go({ view: view({ BTC: -0.7 }), plans: [held('BTC', 'long', 5, { orders: { close_intent: { client_order_id: 'x' } } })] }).moves, [], 'a close that is being confirmed is never sent twice');
        const last = (reason, h, side = 'long') => ({ BTC: { side, at: (NOW - h * 3600) * 1000, reason } });
        eq(go({ view: view({ BTC: 0.7 }), last: last('stop_loss', 3) }).coins.BTC.state, 'cool');
        eq(go({ view: view({ BTC: 0.7 }), last: last('manual_close', 3) }).moves, []);
        eq(go({ view: view({ BTC: 0.7 }), last: last('stop_loss', 25) }).moves.length, 1);
        eq(go({ view: view({ BTC: -0.7 }), last: last('stop_loss', 3) }).moves.length, 1);
        eq(go({ view: view({ BTC: 0.7 }), last: last('strategy_resize', 0) }).moves.length, 1, 'its own exits start no pause');
        eq([isOutside('stop_loss'), isOutside('strategy_exit'), isOutside(null)], [true, false, true]);
      } },
      { name: 'orders: the risk setting and leverage stay on the safe side', fn() {
        const at = (risk, own) => go({ quant: normalizeQuant({ on: true, risk_pct: risk }), settings: settings({ risk: { ...DEFAULT_RISK, risk_pct: own } }), view: view({ ETH: 0.7 }) }).moves[0].plan.risk_usd;
        ok(at(2, 1) <= 100, 'capped by the account’s risk per trade');
        ok(at(2, 2) > 180 && at(0.5, 2) <= 50);
        eq([safeLeverage(0.09, 10), safeLeverage(0.2, 10), safeLeverage(0.6, 10), safeLeverage(0.001, 10)], [5, 2, 1, 10]);
        for (const d of [0.05, 0.09, 0.15, 0.25, 0.4]) ok(1 / safeLeverage(d, 100) >= 2 * d || safeLeverage(d, 100) === 1, 'liquidation is at least twice as far as the stop');
        eq(whoAgrees({ vote: -0.3, votes: [{ id: 'trend-x', vote: -0.5, weight: 1 }, { id: 'burst-x', vote: 0.4, weight: 1 }, { id: 'leader-x', vote: -0.9, weight: 0 }] }), 'trend vote');
        ok(mergeRisk(null).require_sl);
      } },
    ];
  })(),

  // ---------------------------------------------------------------- in the browser
  { name: 'in the browser: same votes as the server, coins in a fixed order, late prices and errors are said out loud', async fn() {
    const { runJob } = await import('../public/trade/js/quant-jobs.js');
    const { assess } = await import('../public/trade/js/core/quant/desk.js');
    const start = Date.UTC(2031, 0, 1) / 1000; // far away from the other tests: the module remembers what it downloaded
    const c = market({ days: 420, seed: 8, trend: 0.003, start });
    const end = c.BTC.at(-1).time + BAR;
    let now = end + 60;
    let down = false;
    let late = null;
    const asked = [];
    const real = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = new URL(url);
      if (down) return { ok: false, status: 503, json: async () => ({}) };
      const [sym, a, b] = ['symbol', 'start', 'end'].map((k) => u.searchParams.get(k));
      const coin = Object.keys(MARKETS).find((k) => MARKETS[k].symbol === sym);
      asked.push(coin);
      await new Promise((r) => setTimeout(r, { BTC: 12, ETH: 8, SOL: 4, XRP: 0 }[coin])); // Bitcoin arrives last
      const list = c[coin].filter((x) => x.time >= Number(a) && x.time <= Number(b) && !(late === coin && x.time >= end - BAR));
      return { ok: true, status: 200, json: async () => ({ result: list.slice().reverse() }) }; // newest first, like Delta
    };
    try {
      const quant = normalizeQuant({ on: true });
      const p = { quant, risk: DEFAULT_RISK, since: end - 30 * DAY, mark: end - 30 * DAY, mode: 'paper' };
      down = true;
      let msg = '';
      try { await runJob('assess', { ...p, now }); } catch (e) { msg = e.message; }
      ok(/couldn’t be loaded from Delta \(Delta answered 503\)/.test(msg), msg);
      down = false;
      late = 'SOL';
      eq(await runJob('assess', { ...p, now }), { late: 'SOL' }, 'never guesses with a missing candle');
      late = null;
      const r = await runJob('assess', { ...p, now });
      eq(Object.keys(r.view.coins), ASSETS);
      const funding = Object.fromEntries(Object.keys(c).map((a) => [a, 0.0001]));
      const want = assess({ candles: c, funding, bar: end, now, ...p });
      for (const a of Object.keys(want.view.coins)) near(r.view.coins[a].vote, want.view.coins[a].vote, 0.002, a);
      eq(r.view.at, end);
      const before = asked.length;
      await runJob('assess', { ...p, now });
      eq(asked.length, before, 'prices are downloaded once');
      eq((await import('../public/trade/js/quant-client.js')).quantJob instanceof Function, true);
    } finally { globalThis.fetch = real; }
  } },

  // ---------------------------------------------------------------- shipped results
  { name: 'the shipped results belong to the shipped rules', fn() {
    eq(Object.keys(TESTED.families), FAMILIES.map((f) => f.id));
    eq(TESTED.report.tested, allSpecs().length);
    eq(TESTED.report.families.map((f) => f.key), FAMILIES.map((f) => specKey(familySpec(f.id))));
    eq(TESTED.curve.book.length, TESTED.curve.btc.length);
    near(TESTED.curve.book.at(-1) - 1, TESTED.book.all.total, 0.03, 'the chart ends where the table says');
    ok(TESTED.split - TESTED.from > 4 * 365 * DAY && TESTED.to - TESTED.split > 600 * DAY, 'over four years to choose, almost two kept back');
    ok(TESTED.book.unseen.yearly > 0 && TESTED.book.unseen.yearly < TESTED.book.chosen.yearly, 'and the honest number is the smaller one');
    ok(CORE.every((f) => TESTED.report.passed.includes(f)));
    eq([LIVE_NEEDS.days, LIVE_NEEDS.trades], [30, 10]);
    eq(levelFor(0.3), 0.5);
  } },
];

export default { name: 'trade: quant lab', tests };
