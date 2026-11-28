// Tests for price alerts: sudden moves, big candles, cooldowns and the browser alert engine.
import { eq, ok, near } from './assert.js';
import { priceMove, bigCandle, moveMessage, candleMessage, createCooldown, trimSamples, mergeAlerts, DEFAULT_ALERTS, newLevel, levelHits, levelMessage, markTriggered, pruneLevels, activeLevels } from '../public/trade/js/core/alerts.js';
import { createAlertEngine } from '../public/trade/js/alerts.js';

const T = Date.parse('2026-11-28T10:00:00Z');
const series = (prices, stepSec = 30, t0 = T) => prices.map((p, i) => ({ t: t0 + i * stepSec * 1000, p }));
function candles(n = 30, { base = 100, range = 1, tf = 300, t0 = 1_700_000_000 } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ time: t0 + i * tf, open: base, high: base + range / 2, low: base - range / 2, close: base + (i % 2 ? 0.1 : -0.1) });
  return out;
}

const tests = [
  { name: 'priceMove: detects a drop from the window high', fn() {
    const s = series([60000, 60100, 60050, 59700, 59300]);
    const mv = priceMove(s, { windowMin: 5, pct: 1, now: s[s.length - 1].t });
    eq(mv.direction, 'down');
    near(mv.pct, -1.33, 0.01);
    eq(mv.from, 60100);
    eq(mv.to, 59300);
    eq(mv.minutes, 2);
  } },
  { name: 'priceMove: detects a rally from the window low and ignores small moves', fn() {
    const s = series([100, 99.5, 100.2, 101]);
    const up = priceMove(s, { windowMin: 5, pct: 1, now: s[3].t });
    eq(up.direction, 'up');
    near(up.pct, 1.51, 0.01);
    eq(priceMove(s, { windowMin: 5, pct: 2, now: s[3].t }), null);
    eq(priceMove([], { pct: 1 }), null);
    eq(priceMove(series([100]), { pct: 0.1, now: T }), null, 'one sample is not a move');
  } },
  { name: 'priceMove: only looks inside the window', fn() {
    const s = series([120, 100, 100.2], 240); // 120 is 8 minutes before the last sample
    eq(priceMove(s, { windowMin: 5, pct: 1, now: s[2].t }), null);
    ok(priceMove(s, { windowMin: 10, pct: 1, now: s[2].t }), 'visible with a longer window');
  } },
  { name: 'bigCandle: flags a closed candle far bigger than ATR, with wick reading', fn() {
    const c = candles(30);
    c.push({ time: c[29].time + 300, open: 100, high: 100.4, low: 96.5, close: 99.8 }); // long lower wick, range 3.9 vs ~1
    const bc = bigCandle(c, { atrMult: 2.5, minPct: 0.6 });
    ok(bc, 'detected');
    eq(bc.direction, 'down');
    eq(bc.wick, 'lower');
    ok(bc.atrMult >= 3.5, `atr multiple ${bc.atrMult}`);
    ok(/long lower wick/.test(candleMessage('ETH', '5m', bc)), 'message mentions the wick');
  } },
  { name: 'bigCandle: skips the still-forming candle and normal candles', fn() {
    const c = candles(30);
    const last = { time: c[29].time + 300, open: 100, high: 104, low: 100, close: 103.8 };
    c.push(last);
    eq(bigCandle(c, { tfSec: 300, nowSec: last.time + 120 }), null, 'forming candle is ignored (previous one is normal)');
    const closed = bigCandle(c, { tfSec: 300, nowSec: last.time + 301 });
    eq(closed.direction, 'up');
    near(closed.bodyPct, 3.8, 1e-9);
    eq(bigCandle(candles(30)), null, 'nothing unusual');
    eq(bigCandle(candles(5)), null, 'too little history');
  } },
  { name: 'bigCandle: respects the minimum % so tiny but "big vs ATR" candles in dead markets are ignored', fn() {
    const c = candles(30, { range: 0.05 });
    c.push({ time: c[29].time + 300, open: 100, high: 100.3, low: 100, close: 100.25 });
    ok(bigCandle(c, { atrMult: 2.5, minPct: 0.1 }), 'counts with a low floor');
    eq(bigCandle(c, { atrMult: 2.5, minPct: 0.6 }), null, '0.3% range is below the 0.6% floor');
  } },
  { name: 'messages read naturally', fn() {
    eq(moveMessage('BTC', { pct: -1.33, minutes: 2, from: 60100, to: 59300 }), 'BTC −1.33% in 2 min (60,100 → 59,300)');
    eq(moveMessage('XRP', { pct: 2.1, minutes: 5, from: 0.94, to: 0.9597 }), 'XRP +2.10% in 5 min (0.9400 → 0.9597)');
  } },
  { name: 'cooldown allows once per window per key', fn() {
    const allow = createCooldown(15);
    eq(allow('BTC:up', T), true);
    eq(allow('BTC:up', T + 5 * 60000), false);
    eq(allow('BTC:down', T + 5 * 60000), true, 'other keys are independent');
    eq(allow('BTC:up', T + 16 * 60000), true);
  } },
  { name: 'trimSamples drops old samples in place', fn() {
    const s = series([1, 2, 3, 4], 60 * 30); // 30-minute steps
    trimSamples(s, s[3].t, 70);
    eq(s.map((x) => x.p), [2, 3, 4]);
  } },
  { name: 'settings merge with defaults', fn() {
    eq(mergeAlerts(null).move_pct, DEFAULT_ALERTS.move_pct);
    eq(mergeAlerts({ move_pct: 2 }).move_pct, 2);
    eq(mergeAlerts({ move_pct: 2 }).timeframes, ['5m', '1h']);
  } },
  { name: 'alert engine: price samples → one alert per direction per cooldown', async fn() {
    let now = T;
    let px = { BTC: 60000 };
    const got = [];
    const eng = createAlertEngine({ getSettings: () => ({ move_pct: 1, move_window_min: 5 }), getPrices: () => px, onAlert: (a) => got.push(a), now: () => now, candles: async () => [] });
    for (const p of [60000, 59900, 59800, 59300, 59200, 59100]) { px = { BTC: p }; eng.tickPrices(); now += 20000; }
    eq(got.length, 1, 'cooldown suppresses repeats');
    eq(got[0].kind, 'move');
    eq(got[0].asset, 'BTC');
    eq(got[0].direction, 'down');
    ok(/BTC −1\.\d+% in/.test(got[0].message), got[0].message);
  } },
  { name: 'alert engine: big candle once per candle, not when disabled', async fn() {
    const nowSec = 1_700_000_000 + 31 * 300 + 10;
    const c = candles(30);
    c.push({ time: c[29].time + 300, open: 100, high: 104, low: 99.9, close: 103.9 });
    const got = [];
    let enabled = true;
    const eng = createAlertEngine({ getSettings: () => ({ enabled, timeframes: ['5m'] }), getPrices: () => ({}), onAlert: (a) => got.push(a), now: () => nowSec * 1000, candles: async () => c });
    await eng.tickCandles();
    await eng.tickCandles();
    const btc = got.filter((a) => a.asset === 'BTC');
    eq(btc.length, 1, 'each candle alerts once');
    eq(btc[0].kind, 'candle');
    eq(btc[0].data.tf, '5m');
    got.length = 0;
    enabled = false;
    await createAlertEngine({ getSettings: () => ({ enabled, timeframes: ['5m'] }), getPrices: () => ({ BTC: 1 }), onAlert: (a) => got.push(a), now: () => nowSec * 1000, candles: async () => c }).tickCandles();
    eq(got.length, 0);
  } },
  { name: 'price alerts: direction from the live price, fire once, prune', fn() {
    const up = newLevel({ asset: 'BTC', price: 60000, ref: 59000, note: '  range high ', now: 0, id: 'a' });
    eq([up.dir, up.note, up.active, up.triggered_at], ['above', 'range high', true, null]);
    const dn = newLevel({ asset: 'ETH', price: 1600, ref: 1650, id: 'b' });
    eq(dn.dir, 'below');
    eq(newLevel({ asset: 'SOL', price: 80, id: 'c' }).dir, 'above', 'no live price → above');
    eq(levelHits([up, dn], { BTC: 59999, ETH: 1601 }).length, 0, 'not reached yet');
    const hits = levelHits([up, dn], { BTC: 60010, ETH: 1650 });
    eq(hits.map((h) => [h.level.id, h.price]), [['a', 60010]]);
    eq(levelMessage(up, 60010), 'BTC rose to 60,010 — your alert at 60,000 · range high');
    eq(levelMessage(dn, 1598.5), 'ETH fell to 1,598.5 — your alert at 1,600');
    const marked = markTriggered([up, dn], ['a'], '2026-01-01T00:00:00.000Z');
    eq([marked[0].active, marked[0].triggered_at, marked[1].active], [false, '2026-01-01T00:00:00.000Z', true]);
    eq(levelHits(marked, { BTC: 61000, ETH: 1500 }).map((h) => h.level.id), ['b'], 'a fired alert stays quiet');
    eq(activeLevels(marked).map((l) => l.id), ['b']);
    eq(pruneLevels(marked, 0).map((l) => l.id), ['b']);
    eq(pruneLevels(marked).map((l) => l.id), ['b', 'a'], 'active first, then the latest fired');
    eq(mergeAlerts({}).levels, []);
    eq(mergeAlerts({ levels: 'nope' }).levels, []);
    ok(mergeAlerts({}).levels !== DEFAULT_ALERTS.levels, 'never shares the default array');
  } },
  { name: 'engine: price alerts fire once, even with automatic alerts off', fn() {
    const got = [];
    const fired = [];
    const levels = [newLevel({ asset: 'SOL', price: 70, ref: 72, id: 'z' })];
    const eng = createAlertEngine({ getSettings: () => ({ enabled: false, levels }), getPrices: () => ({ SOL: 69.9 }), onAlert: (a) => got.push(a), onLevelHit: (id) => fired.push(id), now: () => 1000, candles: async () => [] });
    eng.tickPrices();
    eng.tickPrices();
    eq(got.length, 1);
    eq([got[0].kind, got[0].asset, got[0].direction, got[0].title], ['level', 'SOL', 'down', 'level:z']);
    eq(fired, ['z']);
  } },
];

export default { name: 'trade-alerts', tests };
