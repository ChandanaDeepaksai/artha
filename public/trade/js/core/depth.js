// Order-book and trade-tape maths for the Terminal (pure; browser + Node). Delta's REST book and trades are sized
// in contracts; everything here is converted to US dollars (contracts × contract value × price). Prices are numbers,
// timestamps milliseconds, and the book's sides are best price first.
import { roundToTick } from './markets.js';

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const num = (x) => (x == null || x === '' ? NaN : Number(x));
const cvOf = (cv) => (isNum(cv) && cv > 0 ? cv : 1);

/** Delta timestamps come in µs; accept ns, µs, ms or s and return ms. */
export function toMs(t) {
  const n = num(t);
  if (!isNum(n)) return null;
  const a = Math.abs(n);
  if (a > 1e17) return Math.floor(n / 1e6);
  if (a > 1e14) return Math.floor(n / 1e3);
  if (a > 1e11) return n;
  return n * 1000;
}

/** Delta /v2/l2orderbook result → { bids, asks, ts }; each level { price, size (contracts), usd }. */
export function normBook(result, contractValue = 1) {
  const cv = cvOf(contractValue);
  const side = (rows) => (Array.isArray(rows) ? rows : [])
    .map((r) => {
      const price = num(r && r.price);
      const size = num(r && r.size);
      return { price, size, usd: size * cv * price };
    })
    .filter((l) => isNum(l.price) && l.price > 0 && isNum(l.size) && l.size > 0);
  return {
    bids: side(result && result.buy).sort((a, b) => b.price - a.price),
    asks: side(result && result.sell).sort((a, b) => a.price - b.price),
    ts: toMs(result && result.last_updated_at),
  };
}

/** The fresh top of the book plus the deeper (older) snapshot beyond it — the fresh levels win where both reach. */
export function mergeBook(top, deep) {
  if (!top || !deep) return top || deep || null;
  const lowestBid = top.bids.length ? top.bids[top.bids.length - 1].price : Infinity;
  const highestAsk = top.asks.length ? top.asks[top.asks.length - 1].price : -Infinity;
  return {
    bids: [...top.bids, ...deep.bids.filter((l) => l.price < lowestBid)],
    asks: [...top.asks, ...deep.asks.filter((l) => l.price > highestAsk)],
    ts: top.ts,
  };
}

function wallIn(levels, lo, hi) {
  const inBand = levels.filter((l) => l.price >= lo && l.price <= hi);
  if (!inBand.length) return null;
  let best = inBand[0];
  for (const l of inBand) if (l.usd > best.usd) best = l;
  const sizes = inBand.map((l) => l.usd).sort((a, b) => a - b);
  const m = sizes.length;
  const median = m % 2 ? sizes[(m - 1) / 2] : (sizes[m / 2 - 1] + sizes[m / 2]) / 2;
  return { price: best.price, usd: best.usd, size: best.size, x: median > 0 ? best.usd / median : null, levels: m };
}

/**
 * Read of a book: best bid / ask, mid, spread (price and basis points), the dollar balance of resting bids vs asks
 * within ±`band` (0.5%) of the mid (buyPct + sellPct = 1; 0.5 each when empty), and the biggest level ("wall") on each
 * side within `wallBand` (1%) — with `x` = how many times the side's median level it is. `reach` is how far the book
 * data extends from the mid on its thinner side; `complete` / `wallsComplete` say whether it covers each band.
 */
export function bookStats(book, { band = 0.005, wallBand = 0.01 } = {}) {
  if (!book || !book.bids || !book.asks || !book.bids.length || !book.asks.length) return null;
  const bestBid = book.bids[0].price;
  const bestAsk = book.asks[0].price;
  const mid = (bestBid + bestAsk) / 2;
  const spread = bestAsk - bestBid;
  const sum = (levels, lo, hi) => levels.reduce((a, l) => (l.price >= lo && l.price <= hi ? a + l.usd : a), 0);
  const bidUsd = sum(book.bids, mid * (1 - band), Infinity);
  const askUsd = sum(book.asks, -Infinity, mid * (1 + band));
  const total = bidUsd + askUsd;
  const buyPct = total > 0 ? bidUsd / total : 0.5;
  const reach = Math.min((mid - book.bids[book.bids.length - 1].price) / mid, (book.asks[book.asks.length - 1].price - mid) / mid);
  return {
    bestBid, bestAsk, mid, spread, spreadBps: (spread / mid) * 1e4,
    band, bidUsd, askUsd, buyPct, sellPct: 1 - buyPct,
    reach, complete: reach >= band - 1e-12,
    wallBand, wallsComplete: reach >= wallBand - 1e-12,
    walls: { bid: wallIn(book.bids, mid * (1 - wallBand), Infinity), ask: wallIn(book.asks, -Infinity, mid * (1 + wallBand)) },
  };
}

/**
 * The top `rows` levels per side with running totals: asks highest first (best ask last, next to the mid), bids best
 * first. `pct` = cumulative dollars ÷ the larger side's total, for depth bars.
 */
export function ladder(book, rows = 10) {
  if (!book) return null;
  const n = Math.max(1, Math.floor(rows) || 1);
  const run = (levels) => {
    let cum = 0;
    return (levels || []).slice(0, n).map((l) => { cum += l.usd; return { price: l.price, size: l.size, usd: l.usd, cum }; });
  };
  const bids = run(book.bids);
  const asks = run(book.asks);
  const max = Math.max(bids.length ? bids[bids.length - 1].cum : 0, asks.length ? asks[asks.length - 1].cum : 0);
  const withPct = (r) => ({ ...r, pct: max > 0 ? (r.cum / max) * 100 : 0 });
  return { asks: asks.map(withPct).reverse(), bids: bids.map(withPct), max };
}

/**
 * Delta /v2/trades result → newest first [{ price, size, usd, ts, side }]. side = 'buy' when the buyer was the taker
 * (an aggressive buy), 'sell' when the seller was, null when unknown.
 */
export function normTrades(result, contractValue = 1) {
  const cv = cvOf(contractValue);
  return (Array.isArray(result) ? result : [])
    .map((t) => {
      const price = num(t && t.price);
      const size = num(t && t.size);
      const side = t && t.buyer_role === 'taker' ? 'buy' : t && t.seller_role === 'taker' ? 'sell' : null;
      return { price, size, usd: price * size * cv, ts: toMs(t && t.timestamp), side };
    })
    .filter((t) => isNum(t.price) && t.price > 0 && isNum(t.size) && t.size > 0 && isNum(t.ts))
    .sort((a, b) => b.ts - a.ts);
}

const tradeKey = (t) => `${t.ts}|${t.price}|${t.size}|${t.side}`;

/**
 * Adds a freshly polled page of trades (newest first) to the tape. Trades carry no ids and share whole-second
 * timestamps, so in the seconds both lists cover only the surplus of each identical trade is added. `gap` = the
 * page is full and starts after our newest trade, so some trades in between were probably missed. Trades older
 * than `keepMs` before `now` are dropped.
 */
export function mergeTrades(prev, fresh, { now = Date.now(), keepMs = 6 * 60000, pageSize = 50 } = {}) {
  const old = Array.isArray(prev) ? prev : [];
  const neu = Array.isArray(fresh) ? fresh : [];
  const cut = now - keepMs;
  if (!neu.length || !old.length) return { trades: (old.length ? old : neu).filter((t) => t.ts >= cut), added: old.length ? 0 : neu.length, gap: false };
  const newest = old[0].ts;
  const oldest = neu[neu.length - 1].ts;
  const have = new Map();
  for (const t of old) {
    if (t.ts < oldest) break;
    const k = tradeKey(t);
    have.set(k, (have.get(k) || 0) + 1);
  }
  const add = [];
  for (const t of neu) {
    if (t.ts > newest) { add.push(t); continue; }
    const k = tradeKey(t);
    const n = have.get(k) || 0;
    if (n > 0) have.set(k, n - 1);
    else add.push(t);
  }
  const trades = add.length ? [...add, ...old].sort((a, b) => b.ts - a.ts) : old;
  return { trades: trades.filter((t) => t.ts >= cut), added: add.length, gap: oldest > newest && neu.length >= pageSize };
}

/**
 * Aggressive buying vs selling (taker flow) in the last `windowMs` before `now`: dollars bought and sold by takers,
 * net = buy − sell. `since` = when the tape became complete: if that is inside the window the figures are
 * `partial` and `covered` says how much of it they span. `approx` = a suspected gap (`gapAt`) falls in the window.
 */
export function aggressorFlow(trades, { now = Date.now(), windowMs = 60000, since = null, gapAt = null } = {}) {
  const from = now - windowMs;
  let buy = 0;
  let sell = 0;
  let count = 0;
  for (const t of Array.isArray(trades) ? trades : []) {
    if (t.ts < from) break;
    if (t.side === 'buy') buy += t.usd;
    else if (t.side === 'sell') sell += t.usd;
    else continue;
    count += 1;
  }
  const covered = isNum(since) ? Math.max(0, Math.min(windowMs, now - since)) : windowMs;
  return {
    buy, sell, net: buy - sell, count, windowMs, covered,
    partial: covered < windowMs - 1000,
    approx: isNum(gapAt) && gapAt >= from,
    buyPct: buy + sell > 0 ? buy / (buy + sell) : null,
  };
}

/** "$241K", "$1.2M", "−$650", "+$3.4B": three significant digits, trailing zeros dropped. */
export function fmtCompactUsd(v, { sign = false } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '\u2014';
  const a = Math.abs(n);
  let body;
  if (a < 999.5) body = String(Math.round(a));
  else {
    const units = ['K', 'M', 'B', 'T'];
    let x = a / 1e3;
    let i = 0;
    while (x >= 999.5 && i < units.length - 1) { x /= 1e3; i += 1; }
    const s = x >= 99.95 ? x.toFixed(0) : x >= 9.995 ? x.toFixed(1) : x.toFixed(2);
    body = `${s.includes('.') ? s.replace(/\.?0+$/, '') : s}${units[i]}`;
  }
  const pre = n < 0 && body !== '0' ? '\u2212' : sign && n > 0 && body !== '0' ? '+' : '';
  return `${pre}$${body}`;
}

/** Decimals needed to show every tick of a market (SOL ticks at 0.0001 although prices usually show 2 dp). */
export function tickDecimals(tick) {
  if (!isNum(tick) || tick <= 0) return 2;
  const s = String(tick);
  if (s.includes('e-')) return Number(s.split('e-')[1]) || 2;
  return (s.split('.')[1] || '').length;
}

// ------------------------------------------------------------------ deterministic simulation (offline fallback)

/** FNV-1a hash of the parts → a 32-bit seed. */
export function seedOf(...parts) {
  let h = 2166136261;
  for (const ch of parts.join('|')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Small seeded PRNG (mulberry32): the same seed always gives the same sequence in [0, 1). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A plausible book around `mark` for when Delta can't be reached: one-tick spread, `levels` per side spaced
 * ~0.015% apart (so it reaches past ±1%), sizes of $20K–$150K with a few larger "walls". Same inputs, same book.
 */
export function syntheticBook({ mark, tick = 0.01, contractValue = 1, seed = 1, levels = 80 } = {}) {
  if (!isNum(mark) || mark <= 0) return null;
  const tk = isNum(tick) && tick > 0 ? tick : 0.01;
  const cv = cvOf(contractValue);
  const r = rng(seed);
  const step = Math.max(tk, roundToTick(mark * 0.00015, tk));
  const bid0 = roundToTick(Math.floor(mark / tk - 1e-9) * tk, tk);
  const ask0 = roundToTick(bid0 + tk, tk);
  const level = (price, i) => {
    let usd = (20000 + r() * 130000) * (1 + i / 40);
    if (r() < 0.06) usd *= 4 + r() * 4;
    const size = Math.max(1, Math.round(usd / (cv * price)));
    return { price, size, usd: size * cv * price };
  };
  const bids = [];
  const asks = [];
  for (let i = 0; i < levels; i++) {
    const b = roundToTick(bid0 - i * step, tk);
    if (b > 0) bids.push(level(b, i));
    asks.push(level(roundToTick(ask0 + i * step, tk), i));
  }
  return { bids, asks, ts: null };
}

/**
 * Simulated trades in (from, to] ms around `mark`, newest first. Each whole second is seeded on its own, so
 * consecutive calls never repeat or contradict each other: about one to two trades a second, mixed buyers and sellers.
 */
export function syntheticTrades({ mark, tick = 0.01, contractValue = 1, from, to, seed = 1 } = {}) {
  if (!isNum(mark) || mark <= 0 || !isNum(from) || !isNum(to) || to <= from) return [];
  const tk = isNum(tick) && tick > 0 ? tick : 0.01;
  const cv = cvOf(contractValue);
  const out = [];
  const first = Math.floor(from / 1000) + 1;
  const last = Math.floor(to / 1000);
  for (let s = Math.max(first, last - 900); s <= last; s++) {
    const r = rng(seedOf(seed, s));
    const n = r() < 0.3 ? 0 : 1 + Math.floor(r() * 3);
    const lean = (r() - 0.5) * 0.3;
    for (let k = 0; k < n; k++) {
      const side = r() < 0.5 + lean ? 'buy' : 'sell';
      const price = roundToTick(mark * (1 + (r() - 0.5) * 0.0006 + (side === 'buy' ? 0.00005 : -0.00005)), tk);
      const size = Math.max(1, Math.round((300 * Math.exp(r() * 5)) / (cv * price)));
      out.push({ price, size, usd: size * cv * price, ts: s * 1000, side });
    }
  }
  return out.sort((a, b) => b.ts - a.ts);
}
