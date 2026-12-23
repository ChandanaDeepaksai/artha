// Quant lab in the browser: reads Delta's public 4-hour candles and does the number crunching (votes right now, testing a
// strategy, a full research run). Runs inside quant-worker.js; quant-client.js falls back to the main thread if the
// browser can't start one. Only public prices are read, nothing is sent.
import { DELTA_ENV, MARKETS, ASSETS, normCandles } from './core/markets.js';
import { buildPanel, createLab, deltaFunding, fillFunding, STEP, HOUR, USUAL_FUNDING } from './core/quant/panel.js';
import { familyById } from './core/quant/strategies.js';
import { assess, barsNeeded, lastClose } from './core/quant/desk.js';
import { research, testBook } from './core/quant/research.js';
import { growth } from './core/quant/evidence.js';
import { thin } from './core/quant/monitor.js';

const BAR = STEP * HOUR;
const PAGE = 3900; // Delta serves at most 4,000 candles per request
const ALL = 12000; // more than Delta has: it stops at the listing date
const series = new Map(); // symbol → { rows (oldest first), full }

async function page(symbol, start, end) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(`${DELTA_ENV.prod.rest}/v2/history/candles?resolution=4h&symbol=${encodeURIComponent(symbol)}&start=${start}&end=${end}`, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`Delta answered ${r.status}`);
    return normCandles((await r.json()).result);
  } catch (e) {
    throw new Error(e && e.name === 'AbortError' ? 'Delta took too long to answer. Check your connection and try again.' : `Prices couldn’t be loaded from Delta (${(e && e.message) || 'no connection'}). Try again in a moment.`);
  } finally { clearTimeout(t); }
}

/** At least `bars` candles up to the last finished one, or everything Delta has. Earlier downloads are reused. */
async function load(symbol, bars, now) {
  const bar = lastClose(now);
  let s = series.get(symbol) || { rows: [], full: false };
  const merge = (list) => { const by = new Map(s.rows.map((c) => [c.time, c])); let added = 0; for (const c of list) if (c.time + BAR <= bar && !by.has(c.time)) { by.set(c.time, c); added += 1; } s = { ...s, rows: [...by.values()].sort((a, b) => a.time - b.time) }; return added; };
  const newest = s.rows.length ? s.rows[s.rows.length - 1].time : 0;
  if (newest && newest < bar - BAR) merge(await page(symbol, newest, Math.floor(now)));
  while (!s.full && s.rows.length < bars) {
    const end = s.rows.length ? s.rows[0].time - 1 : Math.floor(now);
    const want = Math.min(PAGE, bars - s.rows.length + 2);
    if (!merge(await page(symbol, end - want * BAR, end))) s.full = true;
  }
  series.set(symbol, s);
  return s.rows;
}

/** Candles (and funding when asked) for all four coins. */
async function history(bars, now, withFunding, onProgress) {
  const candles = {};
  const funding = {};
  let done = 0;
  const total = ASSETS.length * (withFunding ? 2 : 1);
  const tick = () => { done += 1; if (onProgress) onProgress(done / total); };
  await Promise.all(ASSETS.map(async (a) => {
    const sym = MARKETS[a].symbol;
    const rows = await load(sym, bars, now);
    tick();
    // A new listing starts with bars in which nobody traded; they would only confuse the tests.
    const first = rows.findIndex((c) => c.volume > 0);
    candles[a] = (first > 0 && bars === ALL ? rows.slice(first) : rows).slice(-bars);
    if (withFunding) { funding[a] = fillFunding(deltaFunding(await load(`FUNDING:${sym}`, bars, now)), candles[a]); tick(); } else funding[a] = USUAL_FUNDING;
  }));
  const bar = lastClose(now);
  const late = ASSETS.find((a) => !candles[a].length || candles[a][candles[a].length - 1].time !== bar - BAR);
  // Downloads finish in any order; the coins must not.
  const inOrder = (o) => Object.fromEntries(ASSETS.map((a) => [a, o[a]]));
  return { candles: inOrder(candles), funding: inOrder(funding), bar, late };
}

const breathe = () => new Promise((r) => setTimeout(r, 0));

export async function runJob(type, p = {}, onProgress = () => {}) {
  const now = p.now || Date.now() / 1000;
  if (type === 'assess') {
    const { quant, since } = p;
    const h = await history(barsNeeded(quant, { since, now }), now, quant.strategies.some((s) => familyById(s.spec.f).needs === 'funding'));
    if (h.late) return { late: h.late };
    const r = assess({ ...p, candles: h.candles, funding: h.funding, bar: h.bar, now });
    return { list: r.list, view: r.view, track: r.track, guard: r.guard };
  }
  if (type === 'test') {
    onProgress({ done: 0, total: 100, text: 'Loading prices from Delta' });
    const h = await history(ALL, now, true, (x) => onProgress({ done: Math.round(x * 80), total: 100, text: 'Loading prices from Delta' }));
    onProgress({ done: 90, total: 100, text: 'Testing' });
    await breathe();
    const lab = createLab(buildPanel(h.candles, { funding: h.funding, now: h.bar }));
    const r = testBook(lab, p.spec ? p.spec : p.book, { riskPct: p.riskPct || 1 });
    if (!r.ok) return r;
    const { x, ...rest } = r;
    return { ...rest, curve: thin(growth(x), 160) };
  }
  if (type === 'research') {
    onProgress({ done: 0, total: 100, text: 'Loading prices from Delta' });
    const h = await history(ALL, now, true, (x) => onProgress({ done: Math.round(x * 30), total: 100, text: 'Loading prices from Delta' }));
    const lab = createLab(buildPanel(h.candles, { funding: h.funding, now: h.bar }));
    const g = research(lab, { source: 'Delta Exchange India' });
    let t = Date.now();
    for (;;) {
      const { value, done } = g.next();
      if (done) return { at: Math.floor(now), report: value };
      if (Date.now() - t > 40) { onProgress({ done: 30 + Math.round((value.done / value.total) * 70), total: 100, text: value.text }); await breathe(); t = Date.now(); }
    }
  }
  throw new Error(`Unknown job ${type}`);
}
