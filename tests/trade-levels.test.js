// Tests for the Terminal's pro analytics: key levels, floor pivots and volume profile (core/levels.js), order-book
// and tape maths (core/depth.js) and the polling depth feed (depth-feed.js) with a fake network.
import { eq, ok, near } from './assert.js';
import { DAY, dayStart, weekStart, monthStart, floorPivots, keyLevels, volumeProfile, levelList, chartLevels, CHART_KEYS, LEVEL_INFO } from '../public/trade/js/core/levels.js';
import {
  toMs, normBook, mergeBook, bookStats, ladder, normTrades, mergeTrades, aggressorFlow, fmtCompactUsd, tickDecimals,
  seedOf, rng, syntheticBook, syntheticTrades,
} from '../public/trade/js/core/depth.js';
import { createDepthFeed, TOP_DEPTH, DEEP_DEPTH } from '../public/trade/js/depth-feed.js';

const T = (y, m, d, h = 0, mi = 0, s = 0) => Date.UTC(y, m - 1, d, h, mi, s) / 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 34 daily candles, 2026-10-28 (i = 0) … 2026-11-30 (i = 33, a Monday): easy-to-check prices.
const D0 = T(2026, 10, 28);
const day = (i) => {
  const open = 1000 + i * 10;
  return { time: D0 + i * DAY, open, high: open + 7 + (i % 5), low: open - 6 - (i % 3), close: open + 4, volume: 100 + i };
};
const DAILY = Array.from({ length: 34 }, (_, i) => day(i));

const lvl = (price, usd) => ({ price, size: usd / price, usd });
const tr = (ts, price, size, side, usd = price * size) => ({ ts, price, size, side, usd });

const tests = [
  // ---------------------------------------------------------------- calendar (UTC, Monday weeks)
  { name: 'dayStart / weekStart / monthStart use UTC days, Monday weeks and calendar months', fn() {
    const mon = T(2026, 11, 30, 12, 34, 56);
    eq(new Date(T(2026, 11, 30) * 1000).getUTCDay(), 1, 'fixture: 2026-11-30 is a Monday');
    eq(dayStart(mon), T(2026, 11, 30));
    eq(weekStart(mon), T(2026, 11, 30), 'Monday belongs to its own week');
    eq(monthStart(mon), T(2026, 11, 1));
    eq(weekStart(T(2026, 11, 29, 23, 59, 59)), T(2026, 11, 23), 'Sunday night is still last week');
    eq(weekStart(T(2026, 11, 30)), T(2026, 11, 30), 'Monday 00:00 starts a week');
    eq(weekStart(T(2026, 12, 3, 9)), T(2026, 11, 30), 'a Thursday in a week that spans two months');
    eq(monthStart(T(2026, 12, 1)), T(2026, 12, 1), 'first second of December');
    eq(monthStart(T(2026, 11, 30, 23, 59, 59)), T(2026, 11, 1), 'last second of November');
    eq(weekStart(T(2027, 1, 1, 5)), T(2026, 12, 28), 'a week across the new year starts in December');
    eq(monthStart(T(2027, 1, 1, 5)), T(2027, 1, 1));
    eq(weekStart(T(2026, 11, 30, 12) * 1000), T(2026, 11, 30), 'millisecond input');
    eq(dayStart(T(2026, 11, 30, 12) * 1000), T(2026, 11, 30));
    for (let d = 0; d < 14; d++) eq(new Date(weekStart(T(2026, 11, 20 + d, 7)) * 1000).getUTCDay(), 1, `week of Nov ${20 + d} starts on a Monday`);
  } },

  // ---------------------------------------------------------------- floor pivots
  { name: 'floorPivots match hand-computed classic pivots', fn() {
    const p = floorPivots({ high: 110, low: 90, close: 105 });
    near(p.p, 101.666667, 1e-5, 'P = (H+L+C)/3');
    near(p.r1, 113.333333, 1e-5, 'R1 = 2P − L');
    near(p.s1, 93.333333, 1e-5, 'S1 = 2P − H');
    near(p.r2, 121.666667, 1e-5, 'R2 = P + (H − L)');
    near(p.s2, 81.666667, 1e-5, 'S2 = P − (H − L)');
    near(p.r3, 133.333333, 1e-5, 'R3 = H + 2(P − L)');
    near(p.s3, 73.333333, 1e-5, 'S3 = L − 2(H − P)');
    const btc = floorPivots({ high: 60960, low: 58220, close: 59983.5 });
    near(btc.p, 59721.1667, 1e-3);
    near(btc.r1, 61222.3333, 1e-3);
    near(btc.s1, 58482.3333, 1e-3);
    near(btc.r2, 62461.1667, 1e-3);
    near(btc.s2, 56981.1667, 1e-3);
    near(btc.r3, 63962.3333, 1e-3);
    near(btc.s3, 55742.3333, 1e-3);
    ok(btc.s3 < btc.s2 && btc.s2 < btc.s1 && btc.s1 < btc.p && btc.p < btc.r1 && btc.r1 < btc.r2 && btc.r2 < btc.r3, 'ordered S3 < … < R3');
    eq(floorPivots({ high: 90, low: 110, close: 100 }), null, 'inverted high/low');
    eq(floorPivots({ high: 100, low: 90 }), null, 'missing close');
    eq(floorPivots(), null);
  } },

  // ---------------------------------------------------------------- key levels from daily candles
  { name: 'keyLevels on a Monday: yesterday, opens, week range, month open and pivots', fn() {
    const k = keyLevels(DAILY, { now: T(2026, 11, 30, 12) * 1000 });
    eq(k.day, T(2026, 11, 30));
    eq(k.prevDay.time, T(2026, 11, 29), 'previous completed day = Sunday');
    eq([k.pdh, k.pdl, k.pdc], [1329, 1312, 1324]);
    eq(k.todayOpen, 1330);
    eq(k.weekStart, T(2026, 11, 30));
    eq(k.weekOpen, 1330, 'the week opened today');
    eq([k.weekHigh, k.weekLow], [1340, 1324], 'week range = today so far');
    eq(k.monthStart, T(2026, 11, 1));
    eq(k.monthOpen, 1040, 'Nov 1 open');
    near(k.pivots.p, 1321.666667, 1e-5);
    near(k.pivots.r1, 1331.333333, 1e-5);
    near(k.pivots.s1, 1314.333333, 1e-5);
    near(k.pivots.r3, 1348.333333, 1e-5);
    near(k.pivots.s3, 1297.333333, 1e-5);
  } },
  { name: 'keyLevels on a Sunday spans Monday–Sunday and uses Saturday as yesterday', fn() {
    const k = keyLevels(DAILY.slice(0, 33), { now: T(2026, 11, 29, 8) });
    eq([k.pdh, k.pdl, k.pdc], [1318, 1303, 1314], 'Saturday Nov 28');
    eq(k.todayOpen, 1320);
    eq(k.weekStart, T(2026, 11, 23));
    eq(k.weekOpen, 1260, 'Monday Nov 23 open');
    eq(k.weekHigh, 1329, 'highest high Nov 23–29');
    eq(k.weekLow, 1252, 'lowest low Nov 23–29');
    eq(k.monthOpen, 1040);
  } },
  { name: 'keyLevels across a month boundary, with a live price and with today missing', fn() {
    const withDec1 = [...DAILY, day(34)];
    const k = keyLevels(withDec1, { now: T(2026, 12, 1, 3) });
    eq(k.monthStart, T(2026, 12, 1));
    eq(k.monthOpen, 1340, 'December opens with Dec 1');
    eq(k.pdh, 1340, 'yesterday = Nov 30');
    eq(k.weekOpen, 1330, 'week still began Monday Nov 30');
    eq([k.weekHigh, k.weekLow], [1351, 1324]);
    const up = keyLevels(DAILY, { now: T(2026, 11, 30, 12), price: 1400 });
    eq([up.weekHigh, up.weekLow], [1400, 1324], 'a live price above the week high stretches it');
    const dn = keyLevels(DAILY, { now: T(2026, 11, 30, 12), price: 1200 });
    eq([dn.weekHigh, dn.weekLow], [1340, 1200]);
    const stale = keyLevels(DAILY.slice(0, 33), { now: T(2026, 11, 30, 12), price: 1330 });
    eq(stale.pdh, 1329, 'last candle (Nov 29) is yesterday');
    eq([stale.todayOpen, stale.weekOpen, stale.weekHigh, stale.weekLow], [null, null, null, null], 'no candle for today yet');
    ok(stale.pivots && stale.pivots.p > 0, 'pivots still come from yesterday');
    const msShuffled = [...DAILY].reverse().map((c) => ({ ...c, time: c.time * 1000 }));
    eq(keyLevels(msShuffled, { now: T(2026, 11, 30, 12) }), keyLevels(DAILY, { now: T(2026, 11, 30, 12) }), 'order and ms timestamps do not matter');
    eq(keyLevels([], {}), null);
    eq(keyLevels(null), null);
    eq(keyLevels([{ time: 1, open: 1 }]), null, 'invalid candles are ignored');
  } },

  // ---------------------------------------------------------------- volume profile
  { name: 'volumeProfile spreads volume over each candle range and finds POC + 70% value area', fn() {
    const vp = volumeProfile([
      { high: 110, low: 100, volume: 100 },
      { high: 110, low: 105, volume: 50 },
      { high: 100, low: 100, volume: 20 },
    ], { bins: 2 });
    eq([vp.lo, vp.hi, vp.step, vp.total], [100, 110, 5, 170]);
    eq(vp.bins.map((b) => b.vol), [70, 100], '100 split 50/50, 50 all high, the doji all low');
    eq(vp.pocIndex, 1);
    eq(vp.poc, 107.5, 'POC = middle of the busiest bin');
    eq([vp.val, vp.vah], [100, 110], 'value area needs both bins for 70%');
  } },
  { name: 'volumeProfile value area expands toward the busier neighbour', fn() {
    const vols = [1, 2, 3, 10, 30, 20, 8, 5, 1, 0];
    const candles = [{ high: 0, low: 0, volume: 0 }, { high: 10, low: 10, volume: 0 }, ...vols.map((v, i) => ({ high: i + 0.5, low: i + 0.5, volume: v }))];
    const vp = volumeProfile(candles, { bins: 10 });
    eq(vp.bins.map((b) => b.vol), vols);
    eq(vp.total, 80);
    eq([vp.pocIndex, vp.poc], [4, 4.5]);
    eq([vp.vaLow, vp.vaHigh], [3, 5], 'POC 30 → +20 above (50) → +10 below (60 ≥ 56)');
    eq([vp.val, vp.vah], [3, 6]);
    eq(vp.vaVolume, 60);
    const wide = volumeProfile(candles, { bins: 10, valueArea: 0.9 });
    ok(wide.val <= vp.val && wide.vah >= vp.vah && wide.vaVolume >= 72, '90% value area is wider');
  } },
  { name: 'volumeProfile: even spread, ties, conservation and edge cases', fn() {
    const flat = volumeProfile([{ high: 10, low: 0, volume: 100 }], { bins: 4 });
    eq(flat.bins.map((b) => b.vol), [25, 25, 25, 25]);
    eq(flat.pocIndex, 0, 'a tie goes to the lowest bin');
    eq([flat.val, flat.vah], [0, 7.5], 'ties expand upward: 25 → 50 → 75');
    const mixed = Array.from({ length: 60 }, (_, i) => ({ high: 100 + (i % 7) + 3, low: 100 + (i % 7), volume: 10 + (i % 5) * 7 }));
    const vp = volumeProfile(mixed, { bins: 24 });
    near(vp.bins.reduce((a, b) => a + b.vol, 0), vp.total, 1e-6, 'every unit of volume lands in a bin');
    ok(vp.val <= vp.poc && vp.poc <= vp.vah, 'POC inside the value area');
    ok(vp.vaVolume >= 0.7 * vp.total - 1e-9, 'value area holds ≥ 70%');
    eq(vp.bins.length, 24);
    eq(vp.bins[0].lo, vp.lo);
    eq(vp.bins[23].hi, vp.hi);
    const same = volumeProfile([{ high: 5, low: 5, volume: 3 }, { high: 5, low: 5, volume: 4 }]);
    eq([same.bins.length, same.poc, same.val, same.vah, same.total], [1, 5, 5, 5, 7], 'a single price');
    const none = volumeProfile([{ high: 2, low: 1, volume: 0 }]);
    eq([none.poc, none.vah, none.val, none.total], [null, null, null, 0], 'no volume, no POC');
    eq(volumeProfile([]), null);
    eq(volumeProfile([{ high: 1, low: 2, volume: 5 }]), null, 'inverted candles are ignored');
  } },

  // ---------------------------------------------------------------- level list, nearest levels, chart subset
  { name: 'levelList sorts, merges equal prices, measures distance and finds the nearest levels', fn() {
    const kl = { pdh: 110, pdl: 90, pdc: 100, todayOpen: 101, weekOpen: 101, weekHigh: 112, weekLow: 88, monthOpen: 95, pivots: floorPivots({ high: 110, low: 90, close: 100 }) };
    const vp = { poc: 99, vah: 104, val: 96 };
    const { list, above, below } = levelList(kl, vp, 102);
    eq(list.map((l) => l.label), ['R3', 'R2', 'W high', 'PDH \u00b7 R1', 'VAH', 'D open \u00b7 W open', 'PDC \u00b7 P', 'POC', 'VAL', 'M open', 'PDL \u00b7 S1', 'W low', 'S2', 'S3']);
    eq(list.map((l) => l.price), [130, 120, 112, 110, 104, 101, 100, 99, 96, 95, 90, 88, 80, 70]);
    eq(list[3].keys, ['pdh', 'r1']);
    eq(list[3].group, 'day');
    ok(list[3].name.includes('Yesterday\u2019s high') && list[3].name.includes('resistance'), 'merged plain-English names');
    eq(above.label, 'VAH');
    near(above.dist, 1.960784, 1e-5);
    eq(below.label, 'D open \u00b7 W open');
    near(below.dist, -0.980392, 1e-5);
    near(list[list.length - 1].dist, -31.372549, 1e-5);
    const top = levelList(kl, vp, 200);
    eq([top.above, top.below.label], [null, 'R3'], 'price above every level');
    const noPx = levelList(kl, null, null);
    eq([noPx.above, noPx.below, noPx.list[0].dist], [null, null, null]);
    ok(!noPx.list.some((l) => l.key === 'poc'), 'no volume profile, no POC');
    const close = levelList({ pdh: 100.3, pdl: 100 }, null, 99, { eps: 0.5 });
    eq(close.list.length, 1, 'levels within eps merge');
    eq(close.list[0].label, 'PDH \u00b7 PDL');
    eq(levelList(null, null, 100).list, []);
    for (const k of Object.keys(LEVEL_INFO)) ok(LEVEL_INFO[k][0] && LEVEL_INFO[k][1].length > 8, `${k} has a label and a description`);
  } },
  { name: 'chartLevels keeps the nine chart levels and only their labels', fn() {
    const kl = { pdh: 110, pdl: 90, pdc: 100, todayOpen: 101, weekOpen: 101, weekHigh: 112, weekLow: 88, monthOpen: 95, pivots: floorPivots({ high: 110, low: 90, close: 100 }) };
    const lines = chartLevels(levelList(kl, { poc: 99, vah: 104, val: 96 }, 102).list);
    eq(lines.map((l) => l.title), ['PDH \u00b7 R1', 'VAH', 'W open', 'P', 'POC', 'VAL', 'PDL \u00b7 S1']);
    eq(lines.map((l) => l.price), [110, 104, 101, 100, 99, 96, 90]);
    eq(lines.map((l) => l.group), ['day', 'volume', 'open', 'pivot', 'volume', 'volume', 'day']);
    eq(CHART_KEYS.length, 9);
    const all = chartLevels(levelList({ pdh: 9, pdl: 1, weekOpen: 5, pivots: { p: 4, r1: 7, s1: 2, r2: 8, s2: 1.5, r3: 8.5, s3: 1.2 } }, { poc: 3, vah: 6, val: 2.5 }, 5.5).list);
    eq(all.map((l) => l.title).sort(), ['P', 'PDH', 'PDL', 'POC', 'R1', 'S1', 'VAH', 'VAL', 'W open'], 'exactly the nine levels when none coincide');
    eq(chartLevels(null), []);
  } },

  // ---------------------------------------------------------------- order book maths
  { name: 'normBook converts Delta levels to dollars, sorts best first and drops bad rows', fn() {
    const b = normBook({
      buy: [{ price: '99.5', size: 10, depth: '10' }, { price: '100', size: '5' }, { price: 'x', size: 3 }, { price: '98', size: 0 }],
      sell: [{ price: '101', size: 2 }, { price: '100.5', size: 4 }],
      last_updated_at: 1796041981140000,
    }, 0.5);
    eq(b.bids.map((l) => [l.price, l.size, l.usd]), [[100, 5, 250], [99.5, 10, 497.5]]);
    eq(b.asks.map((l) => [l.price, l.size, l.usd]), [[100.5, 4, 201], [101, 2, 101]]);
    eq(b.ts, 1796041981140, 'µs → ms');
    eq(normBook(null), { bids: [], asks: [], ts: null });
    eq([toMs(1796041981140000), toMs(1796041981140), toMs(1796041981), toMs('x')], [1796041981140, 1796041981140, 1796041981000, null]);
  } },
  { name: 'bookStats: mid, spread in bps, ±0.5% buyer/seller balance and 1% walls', fn() {
    const book = {
      bids: [lvl(99.95, 1000), lvl(99.8, 2000), lvl(99.6, 500), lvl(99.0, 5000), lvl(98.0, 9000)],
      asks: [lvl(100.05, 1500), lvl(100.3, 1000), lvl(100.6, 4000), lvl(101.5, 8000)],
    };
    const s = bookStats(book);
    near(s.mid, 100, 1e-9);
    near(s.spread, 0.1, 1e-9);
    near(s.spreadBps, 10, 1e-6);
    eq([s.bestBid, s.bestAsk], [99.95, 100.05]);
    near(s.bidUsd, 3500, 1e-9, 'bids at or above 99.5');
    near(s.askUsd, 2500, 1e-9, 'asks at or below 100.5');
    near(s.buyPct, 0.583333, 1e-5);
    near(s.buyPct + s.sellPct, 1, 1e-12);
    eq([s.walls.bid.price, s.walls.bid.usd, s.walls.bid.levels], [99.0, 5000, 4], 'biggest bid within 1% (98.0 is outside)');
    near(s.walls.bid.share, 0.588235, 1e-5, '5,000 of the 8,500 bid dollars in the band');
    eq([s.walls.ask.price, s.walls.ask.usd, s.walls.ask.levels], [100.6, 4000, 3], 'biggest ask within 1% (101.5 is outside)');
    near(s.walls.ask.share, 0.615385, 1e-5);
    near(s.reach, 0.015, 1e-9);
    eq([s.complete, s.wallsComplete], [true, true]);
    const thin = bookStats({ bids: [lvl(99.99, 10)], asks: [lvl(100.01, 30)] });
    eq([thin.complete, thin.wallsComplete], [false, false], 'a top-of-book snapshot does not cover the bands');
    near(thin.buyPct, 0.25, 1e-12);
    eq(bookStats({ bids: [], asks: [lvl(1, 1)] }), null);
    eq(bookStats(null), null);
    const empty = bookStats({ bids: [lvl(99, 0)], asks: [lvl(101, 0)] });
    eq(empty.buyPct, 0.5, 'no dollars on either side → even');
  } },
  { name: 'mergeBook keeps the fresh top and adds deeper levels beyond it', fn() {
    const top = { bids: [lvl(100, 1), lvl(99.9, 2)], asks: [lvl(100.1, 3), lvl(100.2, 4)], ts: 5 };
    const deep = { bids: [lvl(100, 9), lvl(99.9, 9), lvl(99.8, 5), lvl(99.7, 6)], asks: [lvl(100.1, 9), lvl(100.2, 9), lvl(100.3, 7)], ts: 1 };
    const m = mergeBook(top, deep);
    eq(m.bids.map((l) => [l.price, l.usd]), [[100, 1], [99.9, 2], [99.8, 5], [99.7, 6]]);
    eq(m.asks.map((l) => [l.price, l.usd]), [[100.1, 3], [100.2, 4], [100.3, 7]]);
    eq(m.ts, 5);
    eq(mergeBook(top, null), top);
    eq(mergeBook(null, deep), deep);
  } },
  { name: 'ladder: asks reversed, running totals and depth-bar percentages', fn() {
    const book = { bids: [lvl(100, 10), lvl(99, 20), lvl(98, 30)], asks: [lvl(101, 5), lvl(102, 50), lvl(103, 7)] };
    const l = ladder(book, 2);
    eq(l.max, 55);
    eq(l.asks.map((r) => [r.price, r.cum]), [[102, 55], [101, 5]], 'best ask last, next to the mid');
    eq(l.bids.map((r) => [r.price, r.cum]), [[100, 10], [99, 30]]);
    near(l.asks[0].pct, 100, 1e-9);
    near(l.asks[1].pct, 9.090909, 1e-5);
    near(l.bids[1].pct, 54.545454, 1e-5);
    eq(ladder(book, 10).bids.length, 3, 'fewer levels than rows');
    eq(ladder(null), null);
  } },

  // ---------------------------------------------------------------- trades tape and aggressor flow
  { name: 'normTrades: taker side, µs timestamps, dollars, newest first', fn() {
    const t = normTrades([
      { size: 120, timestamp: 1796041982000000, symbol: 'BTCUSD', price: '59405', buyer_role: 'taker', seller_role: 'maker' },
      { size: 5, timestamp: 1796041983000000, price: '59404.5', buyer_role: 'maker', seller_role: 'taker' },
      { size: 0, timestamp: 1796041984000000, price: '59410', buyer_role: 'taker' },
      { size: 3, timestamp: 1796041981000000, price: '59400' },
    ], 0.001);
    eq(t.map((x) => [x.side, x.price, x.size, x.ts]), [['sell', 59404.5, 5, 1796041983000], ['buy', 59405, 120, 1796041982000], [null, 59400, 3, 1796041981000]]);
    near(t[1].usd, 7128.6, 1e-9, '120 contracts × 0.001 BTC × $59,405');
    eq(normTrades(null), []);
  } },
  { name: 'mergeTrades adds only the surplus of identical same-second trades', fn() {
    const prev = [tr(10000, 100, 1, 'buy'), tr(10000, 100, 1, 'buy'), tr(9000, 99, 2, 'sell')];
    const fresh = [tr(11000, 101, 1, 'buy'), tr(10000, 100, 1, 'buy'), tr(10000, 100, 1, 'buy'), tr(10000, 100, 1, 'buy')];
    const m = mergeTrades(prev, fresh, { now: 12000 });
    eq(m.added, 2, 'the new second plus a third identical trade that printed after the last poll');
    eq(m.trades.map((t) => t.ts), [11000, 10000, 10000, 10000, 9000]);
    eq(m.gap, false);
    const cut = mergeTrades([tr(10000, 100, 1, 'buy'), tr(10000, 100, 1, 'buy')], [tr(12000, 1, 1, 'sell'), tr(11000, 1, 1, 'buy'), tr(10000, 100, 1, 'buy')], { now: 12000 });
    eq(cut.trades.length, 4, 'a page cut mid-second does not delete trades we already have');
    eq(cut.added, 2);
    const again = mergeTrades(m.trades, fresh, { now: 12000 });
    eq([again.added, again.trades.length], [0, 5], 'polling the same page twice adds nothing');
  } },
  { name: 'mergeTrades flags gaps, trims old trades and handles empty lists', fn() {
    const page = Array.from({ length: 50 }, (_, i) => tr(30000 - i * 100, 100, 1, i % 2 ? 'buy' : 'sell'));
    eq(mergeTrades([tr(10000, 1, 1, 'buy')], page, { now: 30000 }).gap, true, 'a full page starting after our newest trade');
    eq(mergeTrades([tr(10000, 1, 1, 'buy')], page.slice(0, 3), { now: 30000 }).gap, false, 'a short page means nothing was skipped');
    const trimmed = mergeTrades([tr(100000, 1, 1, 'buy'), tr(30000, 1, 1, 'sell')], [tr(400000, 2, 1, 'buy')], { now: 400000, keepMs: 360000 });
    eq(trimmed.trades.map((t) => t.ts), [400000, 100000], 'older than 6 minutes is dropped');
    eq(mergeTrades([], page, { now: 30000 }).trades.length, 50);
    eq(mergeTrades(page, [], { now: 30000 }).trades.length, 50);
    eq(mergeTrades(null, null).trades, []);
  } },
  { name: 'aggressorFlow sums taker buys and sells per window with coverage and gap flags', fn() {
    const now = 1000000;
    const tape = [
      tr(now - 10e3, 100, 1, 'buy', 3000), tr(now - 20e3, 100, 1, null, 777), tr(now - 30e3, 100, 1, 'sell', 1000),
      tr(now - 50e3, 100, 1, 'buy', 500), tr(now - 90e3, 100, 1, 'sell', 4000), tr(now - 200e3, 100, 1, 'buy', 2500),
      tr(now - 400e3, 100, 1, 'sell', 9999),
    ];
    const f1 = aggressorFlow(tape, { now, windowMs: 60e3, since: now - 120e3, gapAt: now - 100e3 });
    eq([f1.buy, f1.sell, f1.net, f1.count], [3500, 1000, 2500, 3], 'unknown-side trades are left out');
    eq([f1.partial, f1.approx, f1.covered], [false, false, 60e3]);
    near(f1.buyPct, 0.777778, 1e-5);
    const f5 = aggressorFlow(tape, { now, windowMs: 300e3, since: now - 120e3, gapAt: now - 100e3 });
    eq([f5.buy, f5.sell, f5.net, f5.count], [6000, 5000, 1000, 5]);
    eq([f5.partial, f5.covered, f5.approx], [true, 120e3, true], 'only 2 of 5 minutes seen; a gap inside');
    const quiet = aggressorFlow([], { now, windowMs: 60e3 });
    eq([quiet.buy, quiet.sell, quiet.net, quiet.buyPct, quiet.partial], [0, 0, 0, null, false]);
  } },
  { name: 'fmtCompactUsd and tickDecimals', fn() {
    eq([0, 950, 999.6, 12345, 241000, 1.2e6, 1234567, 999999, 3.1e6].map((v) => fmtCompactUsd(v)), ['$0', '$950', '$1K', '$12.3K', '$241K', '$1.2M', '$1.23M', '$1M', '$3.1M']);
    eq(fmtCompactUsd(-650), '\u2212$650');
    eq(fmtCompactUsd(7e5, { sign: true }), '+$700K');
    eq(fmtCompactUsd(-2.4e6, { sign: true }), '\u2212$2.4M');
    eq(fmtCompactUsd(3.4e9, { sign: true }), '+$3.4B');
    eq(fmtCompactUsd(0, { sign: true }), '$0');
    eq(fmtCompactUsd(NaN), '\u2014');
    eq([0.5, 0.05, 0.0001, 1, 1e-7, 0].map(tickDecimals), [1, 2, 4, 0, 7, 2]);
  } },

  // ---------------------------------------------------------------- simulation
  { name: 'syntheticBook is deterministic, uncrossed, on ticks and reaches past ±1%', fn() {
    const a = syntheticBook({ mark: 59000, tick: 0.5, contractValue: 0.001, seed: 42 });
    eq(JSON.stringify(syntheticBook({ mark: 59000, tick: 0.5, contractValue: 0.001, seed: 42 })), JSON.stringify(a), 'same inputs → same book');
    ok(JSON.stringify(syntheticBook({ mark: 59000, tick: 0.5, contractValue: 0.001, seed: 43 })) !== JSON.stringify(a), 'another seed → another book');
    ok(a.bids[0].price < a.asks[0].price, 'not crossed');
    ok(a.bids[0].price <= 59000 && a.asks[0].price >= 59000, 'straddles the mark');
    near(a.asks[0].price - a.bids[0].price, 0.5, 1e-9, 'one-tick spread');
    for (let i = 1; i < a.bids.length; i++) ok(a.bids[i].price < a.bids[i - 1].price && a.asks[i].price > a.asks[i - 1].price, 'sorted best first');
    ok(a.bids.concat(a.asks).every((l) => Math.abs(l.price * 2 - Math.round(l.price * 2)) < 1e-9 && l.size >= 1 && Math.abs(l.usd - l.size * 0.001 * l.price) < 1e-6), 'tick multiples, whole contracts, dollars');
    const s = bookStats(a);
    ok(s.complete && s.wallsComplete, 'covers both bands');
    const xrp = syntheticBook({ mark: 0.9392, tick: 0.0001, contractValue: 1, seed: 7 });
    ok(xrp.bids[0].price < 0.9392 && xrp.asks[0].price >= 0.9392 && xrp.bids.every((l) => l.price > 0), 'tiny prices work');
    eq(syntheticBook({ mark: 0 }), null);
  } },
  { name: 'syntheticTrades is deterministic per second and consistent across calls', fn() {
    const args = { mark: 100, tick: 0.01, contractValue: 1, seed: seedOf('BTC', 'tape') };
    const whole = syntheticTrades({ ...args, from: 1000000, to: 1120000 });
    eq(JSON.stringify(syntheticTrades({ ...args, from: 1000000, to: 1120000 })), JSON.stringify(whole), 'same window → same trades');
    const split = [...syntheticTrades({ ...args, from: 1060000, to: 1120000 }), ...syntheticTrades({ ...args, from: 1000000, to: 1060000 })];
    eq(JSON.stringify(split), JSON.stringify(whole), 'two halves = the whole window');
    ok(whole.length > 60 && whole.length < 400, `about 1–2 a second (${whole.length})`);
    ok(whole.every((t) => t.ts > 1000000 && t.ts <= 1120000 && t.ts % 1000 === 0), 'inside (from, to]');
    ok(whole.some((t) => t.side === 'buy') && whole.some((t) => t.side === 'sell'), 'both sides');
    ok(whole.every((t) => Math.abs(t.price / 100 - 1) < 0.001), 'within 0.1% of the mark');
    for (let i = 1; i < whole.length; i++) ok(whole[i].ts <= whole[i - 1].ts, 'newest first');
    eq(syntheticTrades({ ...args, from: 5, to: 5 }), []);
    const r1 = rng(9);
    const r2 = rng(9);
    eq([r1(), r1(), r1()], [r2(), r2(), r2()], 'seeded PRNG repeats');
    ok(seedOf('BTC', 1) !== seedOf('ETH', 1), 'seeds differ by asset');
  } },

  // ---------------------------------------------------------------- polling feed (fake network)
  { name: 'createDepthFeed polls Delta, pauses while hidden and stops cleanly', async fn() {
    const calls = [];
    const ok200 = (result) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ success: true, result }) });
    const fetchImpl = (url, opts) => {
      calls.push(url);
      ok(opts && opts.signal, 'requests can be aborted');
      if (url.includes('/v2/l2orderbook/BTCUSD')) return ok200({ buy: [{ price: '100', size: 10 }, { price: '99.5', size: 4 }], sell: [{ price: '100.5', size: 3 }], last_updated_at: Date.now() * 1000 });
      if (url.includes('/v2/trades/BTCUSD')) return ok200([{ price: '100.2', size: 2, timestamp: Math.floor(Date.now() / 1000) * 1e6, buyer_role: 'taker', seller_role: 'maker' }]);
      return Promise.reject(new Error(`unexpected ${url}`));
    };
    const doc = { visibilityState: 'visible', fn: null, addEventListener(t, f) { this.fn = f; }, removeEventListener() { this.fn = null; } };
    let last = null;
    const feed = createDepthFeed({ asset: 'BTC', symbol: 'BTCUSD', contractValue: 0.001, tick: 0.5, getMark: () => 100, onUpdate: (s) => { last = s; }, fetchImpl, every: { book: 20, deep: 40, trades: 30 }, doc, rest: 'https://api.test' });
    await sleep(200);
    ok(last, 'updates arrive');
    eq([last.source.book, last.source.trades, last.simulated], ['live', 'live', false]);
    eq(last.book.bids.map((l) => l.price), [100, 99.5]);
    near(last.book.bids[0].usd, 1, 1e-9, '10 × 0.001 × 100');
    ok(last.deep && last.deep.asks.length === 1, 'deep snapshot kept');
    ok(last.trades.length >= 1 && last.trades[0].side === 'buy', 'tape collected');
    ok(calls.some((u) => u === `https://api.test/v2/l2orderbook/BTCUSD?depth=${TOP_DEPTH}`), 'top of book');
    ok(calls.some((u) => u === `https://api.test/v2/l2orderbook/BTCUSD?depth=${DEEP_DEPTH}`), 'deep book');
    ok(calls.some((u) => u === 'https://api.test/v2/trades/BTCUSD'), 'trades');
    doc.visibilityState = 'hidden';
    await sleep(100);
    const n = calls.length;
    await sleep(150);
    eq(calls.length, n, 'no requests while the page is hidden');
    doc.visibilityState = 'visible';
    doc.fn();
    await sleep(80);
    ok(calls.length > n, 'resumes when visible again');
    feed.stop();
    await sleep(20);
    const m = calls.length;
    await sleep(120);
    eq(calls.length, m, 'no requests after stop()');
    eq(doc.fn, null, 'visibility listener removed');
  } },
  { name: 'createDepthFeed falls back to a simulated book and tape and backs off', async fn() {
    let calls = 0;
    let last = null;
    const feed = createDepthFeed({
      asset: 'BTC', symbol: 'BTCUSD', contractValue: 0.001, tick: 0.5, getMark: () => 59000, onUpdate: (s) => { last = s; },
      fetchImpl: () => { calls += 1; return Promise.reject(new Error('offline')); }, every: { book: 20, deep: 50, trades: 30 }, doc: null,
    });
    await sleep(320);
    feed.stop();
    ok(last && last.simulated, 'flagged as simulated');
    eq([last.source.book, last.source.trades], ['sim', 'sim']);
    ok(last.book.bids[0].price < 59000 && last.book.asks[0].price >= 59000, 'book around the mark');
    eq(last.deep, null, 'no stale deep snapshot mixed in');
    ok(last.trades.length > 50, `five minutes of simulated tape (${last.trades.length})`);
    ok(last.since <= Date.now() - 4.9 * 60000, 'tape coverage starts five minutes back');
    ok(calls >= 3 && calls < 16, `network retries back off (${calls} attempts in ~0.3 s instead of ~30)`);
  } },
];

export default { name: 'Trade terminal: key levels, order book & tape', tests };
