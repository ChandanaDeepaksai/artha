// Tests for Performance → Risk lab / Drawdown (public/trade/js/core/risklab.js) and Markets → "When the market moves"
// (public/trade/js/core/seasonality.js).
import { eq, ok, near } from './assert.js';
import {
  mulberry32, seedFrom, quantile, monteCarlo, kelly, kellyAdvice, sqn, sqnBand, streaks, drawdownSeries, gainToRecover,
  drawdownMeaning, tradeReturns, riskLab, riskMeaning, closedTrades, rMultiple, pctText, probText, oneIn, MIN_TRADES,
} from '../public/trade/js/core/risklab.js';
import {
  zonedParts, candleRange, hourlyRanges, hoursText, hhmm, weekendText, seasonalityNotes, rangePct, heatScale, IST_OFFSET_MIN,
} from '../public/trade/js/core/seasonality.js';

const DAY = 86400;
const sec = (iso) => Date.parse(iso) / 1000;
/** A closed trade: pnl in USD, risk in USD, closed on day `d` of November 2026. */
const trade = (pnl, risk = 100, d = 1, extra = {}) => ({
  id: `t${d}-${pnl}`, status: 'closed', realized_pnl: pnl, risk_usd: risk,
  closed_at: `2026-11-${String(d).padStart(2, '0')}T12:00:00.000Z`, opened_at: `2026-11-${String(d).padStart(2, '0')}T08:00:00.000Z`, ...extra,
});
/** An hourly candle opening at unix second `t` whose high − low is `range` × open. */
const candle = (t, range, open = 100) => ({ time: t, open, high: open * (1 + range / 2), low: open * (1 - range / 2), close: open, volume: 1 });
const MONOTONE = (b) => b.p5 <= b.p25 + 1e-12 && b.p25 <= b.p50 + 1e-12 && b.p50 <= b.p75 + 1e-12 && b.p75 <= b.p95 + 1e-12;

const tests = [
  // ------------------------------------------------------------------ randomness & quantiles
  { name: 'mulberry32: same seed → same sequence, other seed → different, values in [0, 1)', fn() {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const c = mulberry32(43);
    const sa = Array.from({ length: 50 }, () => a());
    const sb = Array.from({ length: 50 }, () => b());
    const sc = Array.from({ length: 50 }, () => c());
    eq(sa, sb, 'same seed');
    ok(sa.some((v, i) => v !== sc[i]), 'different seed differs');
    ok(sa.every((v) => v >= 0 && v < 1), 'range');
    near(sa.reduce((x, y) => x + y, 0) / 50, 0.5, 0.15, 'roughly uniform');
    eq(seedFrom([0.1, -0.2], 100), seedFrom([0.1, -0.2], 100), 'seed hash is stable');
    ok(seedFrom([0.1, -0.2], 100) !== seedFrom([0.1, -0.2], 50), 'seed hash depends on inputs');
  } },
  { name: 'quantile: linear interpolation (PERCENTILE.INC)', fn() {
    const s = [1, 2, 3, 4, 5];
    eq(quantile(s, 0), 1);
    eq(quantile(s, 1), 5);
    eq(quantile(s, 0.5), 3);
    near(quantile(s, 0.25), 2, 1e-12);
    near(quantile([10, 20], 0.95), 19.5, 1e-12);
    eq(quantile([], 0.5), null);
  } },

  // ------------------------------------------------------------------ Monte Carlo
  { name: 'monteCarlo: deterministic per input (default seed is derived from the inputs)', fn() {
    const rets = [0.02, -0.01, 0.015, -0.012, 0.03, -0.008, 0.005, -0.02];
    const a = monteCarlo(rets, { trades: 60, paths: 400 });
    const b = monteCarlo(rets, { trades: 60, paths: 400 });
    eq(JSON.stringify(a), JSON.stringify(b), 'same inputs → identical result');
    eq(a.seed, seedFrom('mc', rets, 60, 400, 0.2, 0.5), 'seed = hash of the inputs');
    const c = monteCarlo(rets, { trades: 60, paths: 400, seed: 7 });
    const d = monteCarlo(rets, { trades: 60, paths: 400, seed: 7 });
    eq(JSON.stringify(c), JSON.stringify(d), 'explicit seed reproduces');
    ok(JSON.stringify(c.bands) !== JSON.stringify(a.bands), 'another seed → another sample');
    const e = monteCarlo([...rets.slice(0, -1), -0.021], { trades: 60, paths: 400 });
    ok(e.seed !== a.seed, 'changing one trade changes the seed');
    eq([a.trades, a.paths, a.samples, a.bands.length], [60, 400, 8, 61]);
    eq(monteCarlo([], {}), null, 'no data → null');
  } },
  { name: 'monteCarlo: percentile bands are monotonic at every step and start at 1', fn() {
    const mc = monteCarlo([0.03, -0.01, 0.01, -0.02, 0.025, -0.015, 0.0, 0.04, -0.03], { trades: 100, paths: 1000 });
    eq(mc.bands[0], { t: 0, p5: 1, p25: 1, p50: 1, p75: 1, p95: 1 }, 'everyone starts at the same equity');
    ok(mc.bands.every(MONOTONE), 'p5 ≤ p25 ≤ p50 ≤ p75 ≤ p95 everywhere');
    ok(MONOTONE(mc.final), 'final percentiles monotonic');
    eq(mc.medianFinal, mc.final.p50);
    ok(mc.bands[100].p95 - mc.bands[100].p5 > mc.bands[10].p95 - mc.bands[10].p5, 'the fan widens with time');
    ok(mc.maxDd.p50 <= mc.maxDd.p95 && mc.maxDd.p50 > 0, 'max drawdown percentiles');
  } },
  { name: 'monteCarlo: all winners → no ruin / no losses; all losers → ruin ≈ 1', fn() {
    const up = monteCarlo([0.01, 0.02, 0.015, 0.005], { trades: 100, paths: 1000 });
    eq([up.riskOfRuin, up.pBelowStart, up.pDrawdown], [0, 0, 0], 'never down');
    ok(up.final.p5 > 1.5, `grows (${up.final.p5.toFixed(2)})`);
    const down = monteCarlo([-0.01, -0.02, -0.015, -0.03], { trades: 100, paths: 1000 });
    near(down.riskOfRuin, 1, 1e-12, 'every path halves');
    near(down.pBelowStart, 1, 1e-12);
    near(down.pDrawdown, 1, 1e-12);
    ok(down.final.p95 < 0.5, 'deep losses');
    const blowup = monteCarlo([-1.5, 0.1], { trades: 30, paths: 200 });
    ok(blowup.bands.every((b) => b.p5 >= 0), 'equity never goes below zero');
    const coin = monteCarlo([0.01, -0.01], { trades: 100, paths: 1000 });
    ok(coin.pBelowStart > 0.35 && coin.pBelowStart < 0.75, `a coin flip ends below the start about half the time (${coin.pBelowStart})`);
    ok(coin.riskOfRuin === 0, 'a ±1% coin flip cannot halve the account in 100 trades… almost never');
  } },
  { name: 'monteCarlo: thresholds — a single −50% trade is ruin, a −20% dip counts as a drawdown', fn() {
    const mc = monteCarlo([-0.5], { trades: 1, paths: 10 });
    eq([mc.riskOfRuin, mc.pDrawdown, mc.pBelowStart], [1, 1, 1]);
    const dip = monteCarlo([-0.2], { trades: 1, paths: 10 });
    eq([dip.riskOfRuin, dip.pDrawdown], [0, 1]);
    const small = monteCarlo([-0.19], { trades: 1, paths: 10 });
    eq(small.pDrawdown, 0);
  } },

  // ------------------------------------------------------------------ Kelly
  { name: 'kelly: f* = W − (1 − W) / R against hand values', fn() {
    near(kelly(0.5, 2).full, 0.25, 1e-12);
    near(kelly(0.5, 2).quarter, 0.0625, 1e-12);
    near(kelly(0.6, 1).full, 0.2, 1e-12);
    near(kelly(0.55, 1.5).full, 0.25, 1e-12);
    near(kelly(0.4, 2).half, 0.05, 1e-12);
    ok(kelly(0.5, 2).edge, 'positive edge');
  } },
  { name: 'kelly: negative or zero edge → 0 and "no edge"; no losses → can’t size', fn() {
    const neg = kelly(0.4, 1);
    near(neg.raw, -0.2, 1e-12);
    eq([neg.full, neg.quarter, neg.edge], [0, 0, false]);
    eq(kelly(0.5, 1).full, 0, 'break-even edge');
    eq(kelly(0.5, 1).edge, false);
    eq(kelly(0.3, 0).edge, false, 'no winners');
    const adv = kellyAdvice(neg, 1);
    eq(adv.verdict, 'no-edge');
    ok(/Kelly says 0%/.test(adv.text) && /no edge/.test(adv.text) && /You risk 1%\./.test(adv.text), adv.text);
    const all = kelly(1, Infinity);
    ok(all.noLosses && all.edge, 'no losing trades');
    eq(kellyAdvice(all, 1).verdict, 'no-losses');
    eq(kelly(null, 2).raw, null, 'missing win rate');
    eq(kellyAdvice(null, 1).verdict, 'unknown');
  } },
  { name: 'kellyAdvice: plain-English sizing note vs your risk %', fn() {
    const k = kelly(0.555, 1); // full ≈ 11 %
    near(k.full, 0.11, 1e-9);
    const a = kellyAdvice(k, 1);
    ok(/^Full Kelly says 11% — most traders use ¼ Kelly: ~2\.\d% per trade\. You risk 1%\./.test(a.text), a.text);
    eq([a.verdict, a.tone], ['within', 'good']);
    eq(kellyAdvice(k, 3).verdict, 'between');
    eq(kellyAdvice(k, 6).verdict, 'aggressive');
    eq(kellyAdvice(k, 12).verdict, 'over');
    ok(/You risk 1\.25%/.test(kellyAdvice(k, 1.25).text), 'decimals kept');
  } },

  // ------------------------------------------------------------------ SQN & streaks
  { name: 'sqn: √n × mean(R) / sd(R) with the n ≤ 100 cap, and its bands', fn() {
    near(sqn([2, -1, 2, -1]), (2 * 0.5) / Math.sqrt(3), 1e-12, 'hand value 0.577');
    eq(sqnBand(sqn([2, -1, 2, -1])).key, 'poor');
    near(sqn([1, 2, 3]), Math.sqrt(3) * 2, 1e-12);
    eq(sqnBand(sqn([1, 2, 3])).label, 'Excellent');
    const long = Array.from({ length: 400 }, (_, i) => (i % 2 ? -1 : 2));
    const sd = 1.5 * Math.sqrt(400 / 399);
    near(sqn(long), (10 * 0.5) / sd, 1e-9, 'capped at √100');
    near(sqn(long, { capN: 0 }), (20 * 0.5) / sd, 1e-9, 'uncapped');
    eq(sqn([1]), null, 'one trade');
    eq(sqn([1, 1, 1]), null, 'no variation');
    eq(sqnBand(sqn([-1, -2, 0.5])).key, 'losing');
    eq([sqnBand(1.59).key, sqnBand(1.6).key, sqnBand(2).key, sqnBand(2.5).key, sqnBand(3).key, sqnBand(5).key, sqnBand(7).key], ['poor', 'below', 'average', 'good', 'excellent', 'superb', 'grail']);
    eq(sqnBand(null), null);
  } },
  { name: 'streaks: longest losing run, break-evens ignored', fn() {
    const s = streaks([10, 20, 0, 30, -5, -6, -7, -8, 15]);
    eq([s.longestWin, s.longestLoss], [3, 4]);
    eq(s.current, { kind: 'win', count: 1 });
    eq(streaks([]).longestLoss, 0);
  } },

  // ------------------------------------------------------------------ trades → returns, the whole lab
  { name: 'tradeReturns: % of equity at the time, R × risk % fallback, daily snapshots', fn() {
    const plans = [trade(100, 50, 1), trade(-55, 50, 2), { status: 'open', realized_pnl: 999 }];
    const a = tradeReturns(plans, { startEquity: 1000 });
    eq(a.returns.map((x) => +x.toFixed(6)), [0.1, -0.05], 'equity rebuilt: 1000 then 1100');
    eq([a.source, a.fromEquity, a.n], ['equity', 2, 2]);
    eq(a.rs, [2, -1.1]);
    const b = tradeReturns(plans, { riskPct: 1 });
    eq(b.returns.map((x) => +x.toFixed(6)), [0.02, -0.011], 'R × 1 %');
    eq(b.source, 'r');
    const hist = [{ date: '2026-11-01', equity: 2000, mode: 'live' }];
    const c = tradeReturns(plans, { equityHistory: hist, riskPct: 1 });
    eq(c.returns.map((x) => +x.toFixed(6)), [0.02, -0.0275], 'day 1 has no earlier snapshot → R; day 2 uses 2000');
    eq(c.source, 'mixed');
    const d = tradeReturns([trade(50, 0, 1)], { riskPct: 1 });
    eq([d.returns.length, d.skipped], [0, 1], 'no equity and no risk → skipped');
    eq(rMultiple({ realized_pnl: 30, risk_usd: 20 }), 1.5);
    eq(closedTrades([{ status: 'cancelled', realized_pnl: 5, closed_at: 'b' }, { status: 'cancelled', realized_pnl: 0 }, { status: 'closed', closed_at: 'a' }]).length, 2);
  } },
  { name: 'riskLab: needs 8 closed trades, then simulates, sizes and scores deterministically', fn() {
    const few = riskLab([trade(10), trade(-5, 100, 2), trade(20, 100, 3)], { startEquity: 10000 });
    eq([few.enough, few.n, few.need, few.minTrades], [false, 3, 5, MIN_TRADES]);
    const pnl = [150, -100, 220, -100, -60, 180, 90, -100, 250, -40, 130, -100];
    const plans = pnl.map((p, i) => trade(p, 100, i + 1));
    const lab = riskLab(plans, { startEquity: 10000, riskPct: 1, trades: 100 });
    ok(lab.enough && lab.mc && lab.mc.paths === 1000 && lab.mc.trades === 100, 'simulated 1,000 × 100');
    eq([lab.n, lab.source, lab.payoffUnit], [12, 'equity', 'R']);
    near(lab.winRate, 6 / 12, 1e-12);
    near(lab.avgWinR, (1.5 + 2.2 + 1.8 + 0.9 + 2.5 + 1.3) / 6, 1e-12);
    near(lab.avgLossR, -(1 + 1 + 0.6 + 1 + 0.4 + 1) / 6, 1e-12);
    near(lab.kelly.full, kelly(0.5, lab.avgWinR / -lab.avgLossR).full, 1e-12);
    near(lab.sqn, sqn(pnl.map((p) => p / 100)), 1e-12);
    eq(lab.streaks.longestLoss, 2);
    ok(lab.mc.bands.every(MONOTONE), 'bands monotonic');
    eq(JSON.stringify(riskLab(plans, { startEquity: 10000, riskPct: 1 })), JSON.stringify(lab), 'same trades → same lab');
    ok(typeof riskMeaning(lab) === 'string' && riskMeaning(lab).includes('12'), riskMeaning(lab));
    const losing = riskLab(pnl.map((p, i) => trade(-Math.abs(p) / 2 + (i % 3 ? 0 : 40), 100, i + 1)), { startEquity: 10000 });
    ok(!losing.kelly.edge && /shrink/.test(riskMeaning(losing)), riskMeaning(losing));
    const unsized = riskLab(pnl.map((p, i) => trade(p, 0, i + 1)), { riskPct: 1 });
    eq([unsized.enough, unsized.reason], [false, 'unsized']);
  } },

  // ------------------------------------------------------------------ drawdown
  { name: 'drawdownSeries: underwater curve, max drawdown, recovery and days since peak', fn() {
    const pts = [['2026-11-01', 100], ['2026-11-02', 110], ['2026-11-03', 99], ['2026-11-04', 105], ['2026-11-05', 121], ['2026-11-06', 115]]
      .map(([time, value]) => ({ time, value }));
    const d = drawdownSeries(pts, { now: Date.parse('2026-11-09T00:00:00Z') });
    eq(d.series.map((p) => +p.value.toFixed(5)), [0, 0, -0.1, -0.04545, 0, -0.04959]);
    eq(d.series[2].time, '2026-11-03', 'times passed through');
    near(d.max.dd, 0.1, 1e-12);
    eq([d.max.at, d.max.peakAt, d.max.recoveredAt, d.max.recovered], ['2026-11-03', '2026-11-02', '2026-11-05', true]);
    eq([d.max.daysToTrough, d.max.recoveryDays, d.max.underwaterDays], [1, 2, 3]);
    near(d.current.dd, 6 / 121, 1e-12);
    near(d.current.toRecover, 121 / 115 - 1, 1e-12);
    eq([d.current.peak, d.current.peakAt, d.current.daysSincePeak, d.current.underwater], [121, '2026-11-05', 4, true]);
    eq(d.longest, { days: 4, from: '2026-11-05', to: null, ongoing: true }, 'the open dip is now the longest');
    eq([d.episodes, d.points], [2, 6]);
    const flat = drawdownSeries([{ time: 1_700_000_000, value: 10 }, { time: 1_700_086_400, value: 12 }, { time: 1_700_172_800, value: 12 }]);
    eq([flat.max.dd, flat.current.dd, flat.current.daysSincePeak, flat.current.underwater], [0, 0, 0, false], 'unix seconds, no dip');
    ok(/No drawdown yet/.test(drawdownMeaning(flat)));
    ok(/needed \+11%/.test(drawdownMeaning(d)), drawdownMeaning(d));
    eq(drawdownSeries([]).series, []);
    near(gainToRecover(0.2), 0.25, 1e-12);
    near(gainToRecover(0.5), 1, 1e-12);
  } },

  // ------------------------------------------------------------------ seasonality
  { name: 'seasonality: candles are filed by weekday × hour in IST (03:30 UTC → 09:00 IST)', fn() {
    eq(IST_OFFSET_MIN, 330);
    const mon0330 = sec('2026-11-23T03:30:00Z'); // Monday
    eq(zonedParts(mon0330), { day: 0, hour: 9, minute: 0 });
    eq(zonedParts(sec('2026-11-22T20:00:00Z')), { day: 0, hour: 1, minute: 30 }, 'Sunday 20:00 UTC is Monday 01:30 IST');
    eq(zonedParts(sec('2026-11-21T18:45:00Z')), { day: 6, hour: 0, minute: 15 }, 'Saturday 18:45 UTC is Sunday 00:15 IST');
    const st = hourlyRanges([candle(mon0330, 0.012), candle(sec('2026-11-22T20:00:00Z'), 0.004)]);
    eq([st.cells[0][9].n, +st.cells[0][9].avg.toFixed(6)], [1, 0.012], 'Monday 09:00 IST bucket');
    eq([st.cells[0][1].n, st.cells[6][1].n, st.cells[0][3].n], [1, 0, 0]);
    eq(st.count, 2);
    near(candleRange({ open: 200, high: 203, low: 199 }), 0.02, 1e-12);
    eq(candleRange({ open: 0, high: 1, low: 0 }), null);
    eq(candleRange({ open: 10, high: 9, low: 11 }), null, 'high below low');
  } },
  { name: 'seasonality: weekend vs weekday ratio and its sentence', fn() {
    const t0 = sec('2026-11-16T00:00:00Z');
    const cs = [];
    for (let i = 0; i < 14 * 24; i++) {
      const t = t0 + i * 3600;
      cs.push(candle(t, zonedParts(t).day >= 5 ? 0.0065 : 0.01));
    }
    const st = hourlyRanges(cs);
    near(st.weekendRatio, 0.65, 1e-9);
    eq(weekendText(st), 'Weekends move 35% less than weekdays');
    near(st.weekday, 0.01, 1e-12);
    eq(st.minute, 30, 'UTC-hour bars open at :30 IST');
    eq(st.count, 336);
    const more = hourlyRanges(cs.map((c) => (zonedParts(c.time).day >= 5 ? candle(c.time, 0.012) : c)));
    eq(weekendText(more), 'Weekends move 20% more than weekdays');
    eq(weekendText(hourlyRanges(cs.map((c) => candle(c.time, 0.01)))), 'Weekends move about as much as weekdays');
    eq(weekendText(hourlyRanges(cs.filter((c) => zonedParts(c.time).day < 5))), null, 'no weekend data');
  } },
  { name: 'seasonality: busiest / quietest hours, peak slot, 30-day window and take-aways', fn() {
    const t0 = sec('2026-11-02T00:00:00Z');
    const cs = [];
    for (let i = 0; i < 28 * 24; i++) {
      const t = t0 + i * 3600;
      const { hour, day } = zonedParts(t);
      let r = 0.005;
      if (hour >= 19 && hour <= 21) r += 0.01;
      if (hour >= 3 && hour <= 5) r -= 0.003;
      if (day === 3 && hour === 20) r += 0.01; // Thursday 20:30 IST spikes
      cs.push(candle(t, r));
    }
    cs.push(cs[10], { time: t0 - 5, open: 0, high: 1, low: 0 }); // duplicate + malformed are ignored
    const st = hourlyRanges(cs);
    eq(st.count, 28 * 24);
    eq([st.busiest, st.quietest], [[20, 19, 21], [3, 4, 5]]);
    eq(st.peak.day, 3);
    eq(st.peak.hour, 20);
    ok(st.min < st.max && st.cells.length === 7 && st.cells.every((r) => r.length === 24), '7 × 24 grid');
    eq(st.cells.flat().filter((c) => c.n).length, 168, 'every slot filled');
    eq(hoursText(st.busiest, st.minute), '19:30–22:30');
    const notes = seasonalityNotes(st);
    const text = notes.map((n) => n.text).join('\n');
    ok(text.includes('Busiest: 19:30–22:30 IST'), text);
    ok(text.includes('Quietest: 03:30–06:30 IST'), text);
    ok(text.includes('Single busiest slot: Thursday 20:30 IST'), text);
    ok(text.includes('Weekends move about as much as weekdays'), text);
    eq(notes.map((n) => n.id), ['busy', 'quiet', 'weekends', 'peak', 'meaning']);
    const recent = hourlyRanges(cs, { days: 7 });
    eq(recent.count, 7 * 24, 'days window keeps the last 7 days');
    eq(seasonalityNotes(hourlyRanges([])), [], 'no data → no claims');
  } },
  { name: 'seasonality: hour labels and spans', fn() {
    eq(hhmm(9, 30), '09:30');
    eq(hhmm(24, 0), '00:00');
    eq(hoursText([18, 19, 20], 30), '18:30–21:30');
    eq(hoursText([3, 9], 30), '03:30–04:30 and 09:30–10:30');
    eq(hoursText([23, 0, 1], 30), '23:30–02:30', 'wraps past midnight');
    eq(hoursText([5, 1, 9], 0), '01:00–02:00, 05:00–06:00 and 09:00–10:00');
    eq(hoursText([]), '');
    eq(rangePct(0.00824), '0.82%');
  } },
  { name: 'seasonality: heat scale clips the spikiest slots so the rest stay readable', fn() {
    const vals = [...Array.from({ length: 100 }, (_, i) => 0.0001 * (i + 1)), 1];
    const st = { cells: [vals.map((avg) => ({ n: 1, avg })), [{ n: 0, avg: null }]] };
    const sc = heatScale(st);
    near(sc.lo, 0.0001, 1e-12);
    near(sc.hi, 0.0093, 1e-9, '92nd percentile');
    eq([sc.max, sc.clipped], [1, true]);
    eq([sc.level(0.0001), sc.level(1)], [0, 1], 'saturates above hi');
    near(sc.level(sc.hi), 1, 1e-12);
    near(sc.level(0.0047), 0.5, 1e-9);
    eq(heatScale({ cells: [[{ n: 0, avg: null }]] }), null, 'no data');
    eq(heatScale({ cells: [[{ n: 2, avg: 0.01 }, { n: 1, avg: 0.01 }]] }).level(0.01), 0.5, 'flat data sits mid-scale');
  } },
  { name: 'formatting helpers', fn() {
    eq([pctText(0.1123), pctText(0.0275), pctText(0.004), pctText(0), pctText(-0.05)], ['11%', '2.8%', '0.4%', '0%', '\u22125%']);
    eq([probText(0), probText(0.004), probText(0.07), probText(0.999), probText(1)], ['0%', '<1%', '7%', '>99%', '100%']);
    eq([oneIn(0.083), oneIn(0.08), oneIn(0.5), oneIn(0)], ['1 in 12', '1 in 13', '5 in 10', 'none']);
  } },
];

export default { name: 'trade-risk', tests };
